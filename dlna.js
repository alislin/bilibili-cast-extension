// ============================================================
// DLNA 发现与控制库（在 content script / 页面上下文执行）
// 从 background.js 迁移而来 —— Chrome 142+ LNA 对 SW 的局域网
// fetch 直接 abort（实测诊断：signal is aborted without reason），
// 页面上下文的局域网 fetch 在用户授权后正常工作。
// ============================================================

// 常见家用网段前缀（扫描顺序，命中即缓存）
const DLNA_PROBE_PORTS = [49152, 9958, 49153, 49154];
const DLNA_SUBNET_PREFIXES = ["192.168.31", "192.168.1", "192.168.0", "192.168.2", "192.168.3", "192.168.5", "10.0.0"];
const AV_TRANSPORT = "urn:schemas-upnp-org:service:AVTransport:1";

function dlnaFetchWithTimeout(url, opts = {}, ms = 4000) {
  return new Promise((resolve, reject) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    // HTTPS 页面 → http:// 局域网 IP 属混合内容，默认被拦；
    // 显式声明 targetAddressSpace 后豁免混合内容检查（LNA 规范，Chrome 138+ 支持）
    if (/^http:\/\/(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.|127\.)/.test(url)) {
      opts.targetAddressSpace = "local";
    }
    fetch(url, { ...opts, signal: ctrl.signal })
      .then((r) => { clearTimeout(timer); resolve(r); })
      .catch((e) => { clearTimeout(timer); reject(e); });
  });
}

function dlnaDecodeXmlEntities(s) {
  return String(s)
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

// 探测 ip:port 是否为 DLNA MediaRenderer
async function dlnaProbeRenderer(ip, port) {
  const base = `http://${ip}:${port}`;
  for (const path of ["/description.xml", "/DeviceDescription.xml", "/dd.xml", "/"]) {
    let text;
    try {
      const res = await dlnaFetchWithTimeout(`${base}${path}`, { method: "GET" }, 2500);
      if (!res.ok) {
        console.log(`[BiliCast] ${base}${path} → HTTP ${res.status}`);
        continue;
      }
      text = await res.text();
    } catch (e) {
      // 把完整失败原因打到控制台（含 net::ERR_ 错误码，能区分 LNA/混合内容/超时）
      console.log(`[BiliCast] ${base}${path} → fetch失败:`, e?.message, e?.cause ? `cause: ${e.cause}` : "");
      continue;
    }
    if (!text || !/<root[\s>]/i.test(text)) continue;
    const friendly = (text.match(/<friendlyName>([^<]+)<\/friendlyName>/i) || [])[1];
    if (!/<serviceType>\s*urn:schemas-upnp-org:service:AVTransport:\d/i.test(text)) continue;

    const urlBaseMatch = text.match(/<URLBase>([^<]+)<\/URLBase>/i);
    // Redmi: URLBase 无尾斜杠 + controlURL 以 / 开头 → 拼接必须恰好一个 "/"
    // （双斜杠路径 "/_urn:..." 会让其简陋 HTTP 栈返回 400 —— 实测）
    const urlBase = (urlBaseMatch ? urlBaseMatch[1] : base).replace(/\/+$/, "");
    let controlURL = "";
    for (const blk of text.match(/<service>[\s\S]*?<\/service>/gi) || []) {
      if (/AVTransport/i.test(blk)) {
        const m = blk.match(/<controlURL>([^<]+)<\/controlURL>/i);
        if (m) {
          const p = m[1].startsWith("/") ? m[1] : "/" + m[1];
          controlURL = urlBase + p; // urlBase 已无尾斜杠，p 已有头斜杠 → 恰好一个 "/"
          break;
        }
      }
    }
    if (!controlURL) continue;
    return {
      ip, port,
      name: dlnaDecodeXmlEntities((friendly || ip).trim()),
      controlURL,
      udn: (text.match(/<UDN>\s*uuid:([^<]+)<\/UDN>/i) || [])[1] || `${ip}:${port}`,
      protocol: "dlna",
    };
  }
  return null;
}

// 阶段1：快速存活探测（600ms，任何 HTTP 响应算活）
async function dlnaAliveProbe(ip, port, timeoutMs = 600) {
  try {
    await dlnaFetchWithTimeout(`http://${ip}:${port}/`, { method: "GET" }, timeoutMs);
    return true;
  } catch (e) {
    // 只记录第一台（.1 网关）的失败原因，避免刷屏；能区分 LNA/混合内容/超时
    if (ip.endsWith(".1")) {
      console.log(`[BiliCast] aliveProbe ${ip}:${port} 失败样本:`, e?.message);
    }
    return false;
  }
}

// 分批并发执行（Chrome 扩展页面对局域网高并发会互相挤占连接池）
async function dlnaPool(items, worker, batchSize = 6) {
  const out = new Array(items.length);
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const results = await Promise.allSettled(slice.map((item, j) => worker(item, i + j)));
    for (let j = 0; j < results.length; j++) out[i + j] = results[j];
    // 给浏览器喘息，避免连接池排队饿死后续批次
    if (i + batchSize < items.length) await new Promise((r) => setTimeout(r, 30));
  }
  return out;
}

// 两阶段扫描一个网段
// Chrome 扩展环境实测：对不存在 IP 的 fetch 静默挂起 → 每个死 IP 都要等满超时。
// 优化：900ms 超时 + 8 并发 + 找到 DLNA 设备立即中止剩余批次（设备发现即目标达成）
async function dlnaScanSubnet(prefix, onProgress) {
  const ips = [];
  for (let i = 1; i <= 254; i++) ips.push(`${prefix}.${i}`);

  const t0 = performance.now();
  const aliveIps = [];
  const found = [];
  const BATCH = 8;
  for (let i = 0; i < ips.length; i += BATCH) {
    const slice = ips.slice(i, i + BATCH);
    const results = await Promise.allSettled(
      slice.map((ip) => dlnaAliveProbe(ip, DLNA_PROBE_PORTS[0], 900))
    );
    let newAlive = [];
    for (let j = 0; j < slice.length; j++) {
      if (results[j].status === "fulfilled" && results[j].value) newAlive.push(slice[j]);
    }
    if (newAlive.length) {
      aliveIps.push(...newAlive);
      // 有活主机：立即做 DLNA 确认，若是渲染器直接返回（提前终止）
      const conf = await Promise.allSettled(newAlive.map((ip) => dlnaProbeRenderer(ip, 49152)));
      for (const r of conf) {
        if (r.status === "fulfilled" && r.value) found.push(r.value);
      }
      if (found.length && onProgress) {
        onProgress(`${prefix}.x 发现 ${found.map((d) => d.name).join(", ")}`);
      }
      if (found.length) {
        console.log(`[BiliCast] ${prefix}.x 提前终止于 IP ${ips[i + BATCH - 1]}，已找到 ${found.length} 台`);
        break;
      }
    }
  }
  const summary = `${prefix}.x 存活主机 ${aliveIps.length} 台 (${Math.round(performance.now() - t0)}ms)`;
  console.log(`[BiliCast] ${summary}${aliveIps.length ? " → " + aliveIps.join(", ") : ""}`);
  if (onProgress) onProgress(summary);
  return found;
}

// 完整发现流程
// 优先级（Chrome 下全网段枚举很慢且不可靠，只在必要时才做）:
//   1. manualDevices / subnetHint / lastGoodSubnet —— 已知网段直接探测（快）
//   2. cachedDevices 直接复用（调用方处理）
//   3. 常见网段全扫（慢，~1-2 分钟，UI 需显示进度）
async function dlnaDiscover({ manualDevices = "", subnetHint = "", lastGoodSubnet = "", onProgress = null, onlyHint = false } = {}) {
  const found = new Map();

  for (const hp of manualDevices.split(/[\s,;]+/).filter(Boolean)) {
    const [ip, portStr] = hp.includes(":") ? hp.split(":") : [hp, "49152"];
    const dev = await dlnaProbeRenderer(ip, parseInt(portStr, 10) || 49152);
    if (dev) {
      found.set(dev.udn, dev);
      if (onProgress) onProgress(`手动设备 ${dev.name} 在线`);
    }
  }

  const prefixes = [];
  if (subnetHint) prefixes.push(subnetHint);
  if (lastGoodSubnet && !prefixes.includes(lastGoodSubnet)) prefixes.push(lastGoodSubnet);
  if (!onlyHint) {
    for (const p of DLNA_SUBNET_PREFIXES) if (!prefixes.includes(p)) prefixes.push(p);
  }

  for (const prefix of prefixes) {
    if (onProgress) onProgress(`正在扫描 ${prefix}.x …（约需 1 分钟）`);
    console.log(`[BiliCast] 开始扫描 ${prefix}.x`);
    let devices = [];
    try {
      devices = await dlnaScanSubnet(prefix, onProgress);
      console.log(`[BiliCast] ${prefix}.x 扫描完成: ${devices.length} 台`);
    } catch (e) {
      console.log(`[BiliCast] ${prefix}.x 扫描异常:`, e);
      if (onProgress) onProgress(`${prefix}.x 扫描出错: ${String(e?.message || e).slice(0, 60)}`);
    }
    for (const d of devices) found.set(d.udn, d);
    if (found.size > 0) {
      return { devices: Array.from(found.values()), goodSubnet: prefix };
    }
  }
  console.log("[BiliCast] 全部网段扫描完毕，未发现设备。扫描顺序:", prefixes.join(" → "));
  return { devices: Array.from(found.values()), goodSubnet: null };
}

// ------------------------- SOAP 控制 -------------------------

function dlnaSoapEnvelope(body) {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
<s:Body>${body}</s:Body></s:Envelope>`;
}

function dlnaXmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function dlnaSoapAction(device, serviceType, action, argsXml = "") {
  const body = `<u:${action} xmlns:u="${serviceType}">${argsXml}</u:${action}>`;
  // Redmi 等嵌入式 UPnP 栈对浏览器自动附加的头（Origin: chrome-extension:// 等）
  // 解析异常，返回 400（Python 同内容无这些头则 200——实测对照）。
  // 对策：先把干净的 SOAP 请求形态写入 DNR 规则头模板，再发请求。
  // 说明：浏览器 fetch 无法省略自动头，只能靠 DNR remove。
  await ensureSoapHeaderRules(device);
  const res = await dlnaFetchWithTimeout(
    device.controlURL,
    {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        SOAPAction: `"${serviceType}#${action}"`,
      },
      body: dlnaSoapEnvelope(body),
    },
    8000
  );
  const text = await res.text();
  if (!res.ok) {
    const desc = (text.match(/<errorDescription>([^<]*)<\/errorDescription>/i) || [])[1] || text.slice(0, 120);
    throw new Error(`${action} 失败(HTTP ${res.status}): ${dlnaDecodeXmlEntities(desc)}`);
  }
  return text;
}

// SOAP 请求头净化规则：对控制URL的 POST 剥掉浏览器自动头
let soapRuleIp = null;
async function ensureSoapHeaderRules(device) {
  const ip = device.ip;
  if (soapRuleIp === ip) return;
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [2],
      addRules: [
        {
          id: 2,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Origin", operation: "remove" },
              { header: "Referer", operation: "remove" },
              { header: "User-Agent", operation: "remove" },
            ],
          },
          condition: {
            urlFilter: `||${ip}/`,
            resourceTypes: ["xmlhttprequest"],
          },
        },
      ],
    });
    soapRuleIp = ip;
  } catch (_) { /* 权限不可用时静默 */ }
}

function dlnaMeta(url, title) {
  const t = dlnaXmlEscape(title || "哔哩哔哩视频");
  // 注意：<res> 里必须放真实 URL（Redmi 固件校验，占位符 '*' 会被 400 拒绝——实测）
  return dlnaXmlEscape(
    `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">` +
    `<item id="bilicast" parentID="0" restricted="1"><dc:title>${t}</dc:title>` +
    `<upnp:class>object.item.videoItem</upnp:class>` +
    `<res protocolInfo="http-get:*:video/mp4:*">${dlnaXmlEscape(url)}</res></item></DIDL-Lite>`
  );
}

async function dlnaSetUriAndPlay(device, mediaUrl, title) {
  // 尝试序列：完整元数据 → 空元数据（部分固件对 DIDL 校验过于严格反而失败）
  // （Redmi 实测：带真实URL的 DIDL 在 Python 200；若浏览器路径仍 400，用空串兜底）
  const attempts = [
    `<InstanceID>0</InstanceID><CurrentURI>${dlnaXmlEscape(mediaUrl)}</CurrentURI>` +
      `<CurrentURIMetaData>${dlnaMeta(mediaUrl, title)}</CurrentURIMetaData>`,
    `<InstanceID>0</InstanceID><CurrentURI>${dlnaXmlEscape(mediaUrl)}</CurrentURI>` +
      `<CurrentURIMetaData></CurrentURIMetaData>`,
  ];
  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      await dlnaSoapAction(device, AV_TRANSPORT, "SetAVTransportURI", attempts[i]);
      console.log(`[BiliCast] SetAVTransportURI 第${i + 1}种形态成功`);
      await dlnaSoapAction(device, AV_TRANSPORT, "Play", `<InstanceID>0</InstanceID><Speed>1</Speed>`);
      return;
    } catch (e) {
      lastErr = e;
      console.log(`[BiliCast] 第${i + 1}种形态失败:`, e.message);
    }
  }
  throw lastErr;
}

const dlnaPlay = (d) => dlnaSoapAction(d, AV_TRANSPORT, "Play", `<InstanceID>0</InstanceID><Speed>1</Speed>`);
const dlnaPause = (d) => dlnaSoapAction(d, AV_TRANSPORT, "Pause", `<InstanceID>0</InstanceID>`);
const dlnaStop = (d) => dlnaSoapAction(d, AV_TRANSPORT, "Stop", `<InstanceID>0</InstanceID>`);
const dlnaSeek = (d, t) => dlnaSoapAction(d, AV_TRANSPORT, "Seek", `<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>${t}</Target>`);

async function dlnaGetPosition(device) {
  try {
    const text = await dlnaSoapAction(device, AV_TRANSPORT, "GetPositionInfo", `<InstanceID>0</InstanceID>`);
    return {
      position: (text.match(/<RelTime>([^<]*)<\/RelTime>/i) || [])[1] || "",
      duration: (text.match(/<TrackDuration>([^<]*)<\/TrackDuration>/i) || [])[1] || "",
    };
  } catch (_) {
    return { position: "", duration: "" };
  }
}
