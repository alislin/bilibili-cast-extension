// ============================================================
// B站投屏助手 — background service worker (v2)
// 架构说明（v2.2）：
//   - 局域网 fetch（DLNA 发现/控制）已迁移到 content script 执行
//     （Chrome 142+ LNA 对 SW 的局域网请求静默 abort，页面上下文不受此限）
//   - SW 只保留：B站接口（TV直链/登录/WAF剥离）+ 消息路由 + 会话状态
//   - 直链解析优先用页面登录态（credentials:include）
// ============================================================

// ------------------------- 常量 -------------------------

const BILI_TV_APPKEY = "4409e2ce8ffd12b8";
const BILI_TV_APPSEC = "59b43e04ad6965f34319062b478f83dd";
const AV_TRANSPORT = "urn:schemas-upnp-org:service:AVTransport:1";

// 探测端口：DLNA 描述(49152起) + 哔哩必连(9958)
const PROBE_PORTS = [49152, 9958, 49153, 49154];
// 常见家用网段前缀（扫描顺序，命中即缓存）
const SUBNET_PREFIXES = ["192.168.31", "192.168.1", "192.168.0", "192.168.2", "192.168.3", "192.168.5", "10.0.0"];

// ------------------------- 存储工具 -------------------------

async function getSettings() {
  return (await chrome.storage.local.get("settings")).settings || {};
}

async function saveSettings(patch) {
  const cur = await getSettings();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

// ------------------------- B站签名与接口 -------------------------

// TV 接口签名：参数字典序 urlencode 拼接 + appsec → md5
function tvSign(params) {
  const keys = Object.keys(params).sort();
  const q = keys
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k])).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`)
    .join("&");
  return { query: q, sign: md5Sync(q + BILI_TV_APPSEC) };
}

// ============================================================
// blueimp-md5 v2.19.0 (MIT) — https://github.com/blueimp/JavaScript-MD5
// 已适配 MV3 Service Worker：挂载到 globalThis（无 define/module 分支）
// ============================================================
!function(n){"use strict";function d(n,t){var r=(65535&n)+(65535&t);return(n>>16)+(t>>16)+(r>>16)<<16|65535&r}function f(n,t,r,e,o,u){return d((u=d(d(t,n),d(e,u)))<<o|u>>>32-o,r)}function l(n,t,r,e,o,u,c){return f(t&r|~t&e,n,t,o,u,c)}function g(n,t,r,e,o,u,c){return f(t&e|r&~e,n,t,o,u,c)}function v(n,t,r,e,o,u,c){return f(t^r^e,n,t,o,u,c)}function m(n,t,r,e,o,u,c){return f(r^(t|~e),n,t,o,u,c)}function c(n,t){var r,e,o,u;n[t>>5]|=128<<t%32,n[14+(t+64>>>9<<4)]=t;for(var c=1732584193,f=-271733879,i=-1732584194,a=271733878,h=0;h<n.length;h+=16)c=l(r=c,e=f,o=i,u=a,n[h],7,-680876936),a=l(a,c,f,i,n[h+1],12,-389564586),i=l(i,a,c,f,n[h+2],17,606105819),f=l(f,i,a,c,n[h+3],22,-1044525330),c=l(c,f,i,a,n[h+4],7,-176418897),a=l(a,c,f,i,n[h+5],12,1200080426),i=l(i,a,c,f,n[h+6],17,-1473231341),f=l(f,i,a,c,n[h+7],22,-45705983),c=l(c,f,i,a,n[h+8],7,1770035416),a=l(a,c,f,i,n[h+9],12,-1958414417),i=l(i,a,c,f,n[h+10],17,-42063),f=l(f,i,a,c,n[h+11],22,-1990404162),c=l(c,f,i,a,n[h+12],7,1804603682),a=l(a,c,f,i,n[h+13],12,-40341101),i=l(i,a,c,f,n[h+14],17,-1502002290),c=g(c,f=l(f,i,a,c,n[h+15],22,1236535329),i,a,n[h+1],5,-165796510),a=g(a,c,f,i,n[h+6],9,-1069501632),i=g(i,a,c,f,n[h+11],14,643717713),f=g(f,i,a,c,n[h],20,-373897302),c=g(c,f,i,a,n[h+5],5,-701558691),a=g(a,c,f,i,n[h+10],9,38016083),i=g(i,a,c,f,n[h+15],14,-660478335),f=g(f,i,a,c,n[h+4],20,-405537848),c=g(c,f,i,a,n[h+9],5,568446438),a=g(a,c,f,i,n[h+14],9,-1019803690),i=g(i,a,c,f,n[h+3],14,-187363961),f=g(f,i,a,c,n[h+8],20,1163531501),c=g(c,f,i,a,n[h+13],5,-1444681467),a=g(a,c,f,i,n[h+2],9,-51403784),i=g(i,a,c,f,n[h+7],14,1735328473),c=v(c,f=g(f,i,a,c,n[h+12],20,-1926607734),i,a,n[h+5],4,-378558),a=v(a,c,f,i,n[h+8],11,-2022574463),i=v(i,a,c,f,n[h+11],16,1839030562),f=v(f,i,a,c,n[h+14],23,-35309556),c=v(c,f,i,a,n[h+1],4,-1530992060),a=v(a,c,f,i,n[h+4],11,1272893353),i=v(i,a,c,f,n[h+7],16,-155497632),f=v(f,i,a,c,n[h+10],23,-1094730640),c=v(c,f,i,a,n[h+13],4,681279174),a=v(a,c,f,i,n[h],11,-358537222),i=v(i,a,c,f,n[h+3],16,-722521979),f=v(f,i,a,c,n[h+6],23,76029189),c=v(c,f,i,a,n[h+9],4,-640364487),a=v(a,c,f,i,n[h+12],11,-421815835),i=v(i,a,c,f,n[h+15],16,530742520),c=m(c,f=v(f,i,a,c,n[h+2],23,-995338651),i,a,n[h],6,-198630844),a=m(a,c,f,i,n[h+7],10,1126891415),i=m(i,a,c,f,n[h+14],15,-1416354905),f=m(f,i,a,c,n[h+5],21,-57434055),c=m(c,f,i,a,n[h+12],6,1700485571),a=m(a,c,f,i,n[h+3],10,-1894986606),i=m(i,a,c,f,n[h+10],15,-1051523),f=m(f,i,a,c,n[h+1],21,-2054922799),c=m(c,f,i,a,n[h+8],6,1873313359),a=m(a,c,f,i,n[h+15],10,-30611744),i=m(i,a,c,f,n[h+6],15,-1560198380),f=m(f,i,a,c,n[h+13],21,1309151649),c=m(c,f,i,a,n[h+4],6,-145523070),a=m(a,c,f,i,n[h+11],10,-1120210379),i=m(i,a,c,f,n[h+2],15,718787259),f=m(f,i,a,c,n[h+9],21,-343485551),c=d(c,r),f=d(f,e),i=d(i,o),a=d(a,u);return[c,f,i,a]}function i(n){for(var t="",r=32*n.length,e=0;e<r;e+=8)t+=String.fromCharCode(n[e>>5]>>>e%32&255);return t}function a(n){var t=[];for(t[(n.length>>2)-1]=void 0,e=0;e<t.length;e+=1)t[e]=0;for(var r=8*n.length,e=0;e<r;e+=8)t[e>>5]|=(255&n.charCodeAt(e/8))<<e%32;return t}function e(n){for(var t,r="0123456789abcdef",e="",o=0;o<n.length;o+=1)t=n.charCodeAt(o),e+=r.charAt(t>>>4&15)+r.charAt(15&t);return e}function r(n){return unescape(encodeURIComponent(n))}function o(n){return i(c(a(n=r(n)),8*n.length))}function u(n,t){return function(n,t){var r,e=a(n),o=[],u=[];for(o[15]=u[15]=void 0,16<e.length&&(e=c(e,8*n.length)),r=0;r<16;r+=1)o[r]=909522486^e[r],u[r]=1549556828^e[r];return t=c(o.concat(a(t)),512+8*t.length),i(c(u.concat(t),640))}(r(n),r(t))}function t(n,t,r){return t?r?u(t,n):e(u(t,n)):r?o(n):e(o(n))}n.md5=t}(globalThis);
//# sourceMappingURL=md5.min.js.map

function md5Sync(s) { return globalThis.md5(s); }

function fetchWithTimeout(url, opts = {}, ms = 8000) {
  return new Promise((resolve, reject) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    // 局域网 IP 请求：声明 targetAddressSpace 让 LNA/混合内容检查按本地处理
    // （对公网域无效但无害——Chrome 会忽略不匹配的声明并按真实地址空间校验）
    if (/^http:\/\/(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.|127\.)/.test(url)) {
      opts.targetAddressSpace = "local";
    }
    fetch(url, { ...opts, signal: ctrl.signal })
      .then((r) => { clearTimeout(timer); resolve(r); })
      .catch((e) => { clearTimeout(timer); reject(e); });
  });
}

// TV playurl：单文件 mp4（720P 上限，电视直连 CDN）
async function tvPlayurl(bvid, cid, qnWanted = 80) {
  await stripOriginForBili();
  const { accessKey } = await chrome.storage.local.get("accessKey");
  const params = {
    access_key: accessKey || "",
    actionKey: "appkey",
    appkey: BILI_TV_APPKEY,
    build: 106500,
    cid: String(cid),
    device: "android",
    fnval: 0,
    fnver: 0,
    fourk: 1,
    mid: 0,
    mobi_app: "android_tv_yst",
    object_id: bvidToAid(bvid), // TV 接口 object_id 接受 aid
    ogv_aid: bvidToAid(bvid),
    platform: "android",
    playurl_type: 1,
    protocol: 0,
    qn: qnWanted,
    ts: Math.floor(Date.now() / 1000),
  };
  const { query, sign } = tvSign(params);
  const res = await fetchWithTimeout(
    `https://api.bilibili.com/x/tv/playurl?${query}&sign=${sign}`,
    {},
    8000
  );
  const j = await res.json();
  if (j.code !== 0 || !j.data) throw new Error(`TV接口错误 ${j.code}: ${j.message || ""}`);
  const durl = j.data.durl || [];
  if (!durl.length || !durl[0].url) throw new Error("无单文件直链(可能为番剧/充电/DRM)");
  const fmt = (j.data.support_formats || []).find((f) => f.quality === j.data.quality);
  return {
    url: durl[0].url,
    backup: (durl[0].backup_url || []).filter(Boolean),
    quality: j.data.quality,
    qualityLabel: (fmt && (fmt.display_desc || fmt.new_description)) || String(j.data.quality),
  };
}

// html5 接口兜底（无需登录；未登录通常 360P，登录 720P）
async function html5Playurl(bvid, cid) {
  await stripOriginForBili();
  const q = new URLSearchParams({
    bvid, cid: String(cid), qn: "80", fnver: "0", fnval: "1",
    fourk: "1", platform: "html5", high_quality: "1", try_look: "1",
  });
  const res = await fetchWithTimeout(`https://api.bilibili.com/x/player/playurl?${q}`, { credentials: "include" });
  const j = await res.json();
  if (j.code !== 0 || !j.data) throw new Error(`html5接口错误 ${j.code}: ${j.message || ""}`);
  const durl = j.data.durl || [];
  if (!durl.length || !durl[0].url) throw new Error("无MP4直链");
  const fmt = (j.data.support_formats || []).find((f) => f.quality === j.data.quality);
  return {
    url: durl[0].url,
    backup: (durl[0].backup_url || []).filter(Boolean),
    quality: j.data.quality,
    qualityLabel: (fmt && (fmt.display_desc || fmt.new_description)) || String(j.data.quality),
  };
}

// ------------------------- 直链解析（多级回退） -------------------------
// 优先级（画质从高到低的现实约束下，取「能拿到的高画质 + 稳定」）:
//   1. html5 接口 + 浏览器Cookie：登录态可给 720P；关键优势——随浏览器登录态走，无需 TV 扫码
//   2. TV 接口 + access_key：720P（TV投屏标记服务端硬上限），需扫码，作为接口波动时的备路
//   3. html5 接口 + try_look：完全无凭据，360P 兜底
async function resolveStream(bvid, cid) {
  const errors = [];
  // 1) html5 + Cookie（浏览器登录态，含大会员）
  try {
    const r = await html5Playurl(bvid, cid);
    if (r.quality >= 64) return r; // ≥720P 就够，直接用
    errors.push(`html5+Cookie: 仅${r.qualityLabel}`);
  } catch (e) {
    errors.push(`html5+Cookie: ${e.message}`);
  }
  // 2) TV 接口 + access_key
  try {
    const r = await tvPlayurl(bvid, cid, 80);
    return r;
  } catch (e) {
    errors.push(`TV接口: ${e.message}`);
  }
  // 3) html5 + try_look（无凭据兜底——html5Playurl 已带 try_look，走到这里说明连它都失败）
  throw new Error("所有直链通道失败: " + errors.join(" | "));
}

// BV→aid 转换（bilibili-API-collect 标准算法，已用 BV1mW421A7nM↔1851090507 验证）
const BV_ALPHABET = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";
const BV_BASE = 58;
const BV_XOR = 23442827791579n;
const BV_MASK = (1n << 51n) - 1n;
const BV_ENCODE_MAP = [8, 7, 0, 5, 1, 3, 2, 4, 6];
const BV_DECODE_MAP = [...BV_ENCODE_MAP].reverse();

function bvidToAid(bvid) {
  try {
    const payload = bvid.slice(3); // 去掉 "BV1"
    let tmp = 0n;
    for (const pos of BV_DECODE_MAP) {
      const idx = BV_ALPHABET.indexOf(payload[pos]);
      if (idx < 0) return 0;
      tmp = tmp * BigInt(BV_BASE) + BigInt(idx);
    }
    return String((tmp & BV_MASK) ^ BV_XOR);
  } catch (_) {
    return 0;
  }
}

// ------------------------- 设备发现 -------------------------

async function probeRenderer(ip, port) {
  const base = `http://${ip}:${port}`;
  for (const path of ["/description.xml", "/DeviceDescription.xml", "/dd.xml", "/"]) {
    let text;
    try {
      const res = await fetchWithTimeout(`${base}${path}`, { method: "GET" }, 2500);
      if (!res.ok) continue;
      text = await res.text();
    } catch (_) {
      continue;
    }
    if (!text || !/<root[\s>]/i.test(text)) continue;
    const friendly = (text.match(/<friendlyName>([^<]+)<\/friendlyName>/i) || [])[1];
    if (!/<serviceType>\s*urn:schemas-upnp-org:service:AVTransport:\d/i.test(text)) continue;

    const urlBaseMatch = text.match(/<URLBase>([^<]+)<\/URLBase>/i);
    const urlBase = (urlBaseMatch ? urlBaseMatch[1] : base).replace(/\/$/, "");
    let controlURL = "";
    for (const blk of text.match(/<service>[\s\S]*?<\/service>/gi) || []) {
      if (/AVTransport/i.test(blk)) {
        const m = blk.match(/<controlURL>([^<]+)<\/controlURL>/i);
        if (m) {
          // Redmi 固件返回相对路径 "/_urn:schemas-upnp-org:..._control"，
          // 拼接规则（实测）：base + "/" + path（去重复斜杠），且路径中 ':' 不能 URL 编码
          const p = m[1].startsWith("/") ? m[1] : "/" + m[1];
          controlURL = urlBase + (urlBase.endsWith("/") ? p : "/" + p);
          break;
        }
      }
    }
    if (!controlURL) continue;
    return {
      ip, port,
      name: decodeXmlEntities((friendly || ip).trim()),
      controlURL,
      udn: (text.match(/<UDN>\s*uuid:([^<]+)<\/UDN>/i) || [])[1] || `${ip}:${port}`,
      protocol: "dlna",
    };
  }
  return null;
}

function decodeXmlEntities(s) {
  return String(s)
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

// 注：MV3 SW 无原始 TCP 套接字，端口探测由 fetch 完成。
// 两阶段扫描策略（v2 优化）：
//   阶段1: 对每个 IP 发一个 600ms 短超时 HEAD（任何 HTTP 响应 = 该机有 HTTP 服务）
//   阶段2: 只对有响应的机器拉设备描述 XML 判定是否 DLNA
//   收益：错误网段耗时从 ~40s 降到 ~3-5s（不在线 IP 在 600ms 内放弃）

// 阶段1：快速存活探测（任何 HTTP 状态码都算「活」，含 404/500）
async function aliveProbe(ip, port, timeoutMs = 600) {
  try {
    const res = await fetchWithTimeout(`http://${ip}:${port}/`, { method: "GET" }, timeoutMs);
    return true; // 有 HTTP 响应（无论状态码）= 服务存在
  } catch (e) {
    lastProbeError = String(e?.message || e).slice(0, 100); // 记录最后一个失败原因（供诊断）
    return false; // 超时/拒绝 = 不在线或端口关闭
  }
}
let lastProbeError = null;

// 两阶段扫描一个网段：返回发现的 DLNA 设备数组
async function scanSubnet(prefix, onProgress) {
  const ips = [];
  for (let i = 1; i <= 254; i++) ips.push(`${prefix}.${i}`);

  // 阶段1：全子网存活探测（高并发 254，每个 600ms 超时 → 理论最坏 ~1s 数批完成）
  const alive = [];
  const BATCH1 = 254; // 一轮全并发（SW fetch 无连接数硬限制，实测内网可行）
  const t0 = Date.now();
  const probes = ips.map((ip) => aliveProbe(ip, PROBE_PORTS[0], 600));
  const r1 = await Promise.allSettled(probes);
  let fulfilled = 0, rejected = 0, sampleErr = null;
  for (let i = 0; i < ips.length; i++) {
    if (r1[i].status === "fulfilled" && r1[i].value) alive.push(ips[i]);
    if (r1[i].status === "fulfilled") fulfilled++;
    else {
      rejected++;
      if (!sampleErr && r1[i].reason) sampleErr = String(r1[i].reason?.message || r1[i].reason).slice(0, 120);
    }
  }
  diag(`${prefix} 阶段1: 存活${alive.length}台 fulfilled=${fulfilled} rejected=${rejected}${sampleErr ? ` 样本错误: ${sampleErr}` : ""}${lastProbeError ? ` 最后catch: ${lastProbeError}` : ""}`, t0);
  if (onProgress) onProgress(`${prefix}.x 存活主机 ${alive.length} 台 (${Date.now() - t0}ms)`);

  if (!alive.length) return [];

  // 阶段2：只对存活主机试 49152 端口的设备描述（次要端口只在无结果时补）
  const devices = [];
  const t1 = Date.now();
  const results = await Promise.allSettled(alive.map((ip) => probeRenderer(ip, 49152)));
  let sampleErr2 = null;
  for (const r of results) {
    if (r.status === "fulfilled" && r.value) devices.push(r.value);
    else if (!sampleErr2 && r.reason) sampleErr2 = String(r.reason?.message || r.reason).slice(0, 120);
  }
  diag(`${prefix} 阶段2: DLNA确认${devices.length}台${sampleErr2 ? ` 样本错误: ${sampleErr2}` : ""}`, t1);
  if (onProgress) onProgress(`${prefix}.x DLNA确认 ${devices.length} 台 (${Date.now() - t1}ms)`);
  return devices;
}

// ------------------------- 诊断日志（popup 可导出） -------------------------
const DIAG_KEY = "swDiagLog";
function diag(msg, t0 = null) {
  const line = { at: new Date().toLocaleTimeString(), msg: t0 ? `${msg} (${Date.now() - t0}ms)` : msg };
  try {
    chrome.storage.local.get(DIAG_KEY).then(({ swDiagLog }) => {
      const list = swDiagLog || [];
      list.unshift(line);
      return chrome.storage.local.set({ [DIAG_KEY]: list.slice(0, 40) });
    }).catch(() => {});
  } catch (_) {}
}

async function discoverDevices(forceRescan = false, onProgress = null) {
  const s = await getSettings();
  const found = new Map();
  diag(`discover 开始: forceRescan=${forceRescan} subnetHint=${s.subnetHint || "-"} lastGood=${s.lastGoodSubnet || "-"} manual=${s.manualDevices || "-"}`);

  // 0) 缓存优先（未强制刷新时直接返回，UI 端再异步验证）
  if (!forceRescan && s.cachedDevices && s.cachedDevices.length) {
    return { devices: s.cachedDevices, fromCache: true };
  }

  // 1) 手动设备优先（手动 IP 的网段自动置顶）
  for (const hp of (s.manualDevices || "").split(/[\s,;]+/).filter(Boolean)) {
    const [ip, portStr] = hp.includes(":") ? hp.split(":") : [hp, "49152"];
    const dev = await probeRenderer(ip, parseInt(portStr, 10) || 49152);
    if (dev) {
      found.set(dev.udn, dev);
      if (!s.subnetHint) {
        await saveSettings({ subnetHint: ip.split(".").slice(0, 3).join(".") });
      }
    }
  }

  // 2) 网段顺序：手动/缓存网段 > 上次成功网段 > 常见前缀
  const prefixes = [];
  if (s.subnetHint) prefixes.push(s.subnetHint);
  if (s.lastGoodSubnet && !prefixes.includes(s.lastGoodSubnet)) prefixes.push(s.lastGoodSubnet);
  for (const p of SUBNET_PREFIXES) if (!prefixes.includes(p)) prefixes.push(p);

  for (const prefix of prefixes) {
    if (onProgress) onProgress(`正在扫描 ${prefix}.x …`);
    const devices = await scanSubnet(prefix, onProgress);
    for (const d of devices) found.set(d.udn, d);
    if (found.size > 0) {
      await saveSettings({ lastGoodSubnet: prefix });
      break; // 命中网段即停（后续网段不扫）
    }
  }

  const devices = Array.from(found.values());
  if (devices.length) await saveSettings({ cachedDevices: devices, cachedAt: Date.now() });
  return { devices, fromCache: false };
}

// ------------------------- SOAP 控制 -------------------------

function soapEnvelope(body) {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
<s:Body>${body}</s:Body></s:Envelope>`;
}

function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function soapAction(device, serviceType, action, argsXml = "") {
  const body = `<u:${action} xmlns:u="${serviceType}">${argsXml}</u:${action}>`;
  const res = await fetchWithTimeout(
    device.controlURL,
    {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        SOAPAction: `"${serviceType}#${action}"`,
      },
      body: soapEnvelope(body),
    },
    8000
  );
  const text = await res.text();
  if (!res.ok) {
    const desc = (text.match(/<errorDescription>([^<]*)<\/errorDescription>/i) || [])[1] || text.slice(0, 120);
    throw new Error(`${action} 失败(HTTP ${res.status}): ${decodeXmlEntities(desc)}`);
  }
  return text;
}

function dlnaMeta(title) {
  const t = xmlEscape(title || "哔哩哔哩视频");
  return xmlEscape(
    `<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">` +
    `<item id="bilicast" parentID="0" restricted="1"><dc:title>${t}</dc:title>` +
    `<upnp:class>object.item.videoItem</upnp:class>` +
    `<res protocolInfo="http-get:*:video/mp4:*">*</res></item></DIDL-Lite>`
  );
}

async function dlnaSetUriAndPlay(device, mediaUrl, title) {
  await soapAction(
    device, AV_TRANSPORT, "SetAVTransportURI",
    `<InstanceID>0</InstanceID><CurrentURI>${xmlEscape(mediaUrl)}</CurrentURI>` +
    `<CurrentURIMetaData>${dlnaMeta(title)}</CurrentURIMetaData>`
  );
  await soapAction(device, AV_TRANSPORT, "Play", `<InstanceID>0</InstanceID><Speed>1</Speed>`);
}

const dlnaPlay = (d) => soapAction(d, AV_TRANSPORT, "Play", `<InstanceID>0</InstanceID><Speed>1</Speed>`);
const dlnaPause = (d) => soapAction(d, AV_TRANSPORT, "Pause", `<InstanceID>0</InstanceID>`);
const dlnaStop = (d) => soapAction(d, AV_TRANSPORT, "Stop", `<InstanceID>0</InstanceID>`);
const dlnaSeek = (d, t) => soapAction(d, AV_TRANSPORT, "Seek", `<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>${t}</Target>`);

async function dlnaGetPosition(device) {
  try {
    const text = await soapAction(device, AV_TRANSPORT, "GetPositionInfo", `<InstanceID>0</InstanceID>`);
    return {
      position: (text.match(/<RelTime>([^<]*)<\/RelTime>/i) || [])[1] || "",
      duration: (text.match(/<TrackDuration>([^<]*)<\/TrackDuration>/i) || [])[1] || "",
    };
  } catch (_) {
    return { position: "", duration: "" };
  }
}

// ------------------------- 全局错误捕获（供 popup 诊断显示） -------------------------
// SW 的未捕获异常只会出现在 chrome://extensions 的「错误」按钮里，用户看不到内容。
// 捕获后存 storage，popup 打开时展示最后几条。
const ERR_KEY = "swErrors";
function recordSwError(context, err) {
  try {
    chrome.storage.local.get(ERR_KEY).then(({ swErrors }) => {
      const list = swErrors || [];
      list.unshift({
        at: new Date().toLocaleTimeString(),
        context,
        message: String((err && err.message) || err),
        stack: String((err && err.stack) || "").split("\n").slice(0, 3).join(" | "),
      });
      return chrome.storage.local.set({ [ERR_KEY]: list.slice(0, 10) });
    }).catch(() => {});
  } catch (_) { /* 忽略 */ }
}

try {
  self.addEventListener("error", (e) => recordSwError("uncaught", e.error || e.message));
  self.addEventListener("unhandledrejection", (e) => recordSwError("unhandled-rejection", e.reason));
} catch (_) { /* 非SW环境（测试）忽略 */ }

// ------------------------- WAF 对策：剥离 Origin 头 -------------------------
// B站 WAF 对 Origin: chrome-extension:// 的请求返回 412+HTML（实测），
// MV3 SW 的 fetch 无法手动删 Origin，用 declarativeNetRequest 动态规则剥离。
// 同时剥离 Referer（非必需头，避免类似问题）。
let originRuleAdded = false;
async function stripOriginForBili() {
  if (originRuleAdded) return;
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: [
        {
          id: 1,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Origin", operation: "remove" },
              { header: "Referer", operation: "remove" },
            ],
          },
          condition: {
            requestDomains: ["bilibili.com", "bilibili.tv"],
            resourceTypes: ["xmlhttprequest"],
          },
        },
      ],
    });
    originRuleAdded = true;
  } catch (e) {
    // 权限不可用时静默降级（fetch 仍可能成功，取决于WAF当时策略）
  }
}

// ------------------------- TV 扫码登录 -------------------------

async function tvLoginStart() {
  await stripOriginForBili();
  const params = { appkey: BILI_TV_APPKEY, local_id: "0", ts: Math.floor(Date.now() / 1000) };
  const { query, sign } = tvSign(params);
  const res = await fetchWithTimeout(
    `https://passport.bilibili.com/x/passport-tv-login/qrcode/auth_code?${query}&sign=${sign}`,
    { method: "POST" },
    8000
  );
  const j = await res.json();
  if (j.code !== 0) throw new Error(`二维码申请失败 ${j.code}: ${j.message}`);
  await chrome.storage.local.set({ tvAuthCode: j.data.auth_code, tvAuthCodeAt: Date.now() });
  return { authCode: j.data.auth_code, qrUrl: j.data.url };
}

async function tvLoginPoll() {
  await stripOriginForBili();
  const { tvAuthCode } = await chrome.storage.local.get("tvAuthCode");
  if (!tvAuthCode) return { status: "no_auth_code" };
  const params = { appkey: BILI_TV_APPKEY, auth_code: tvAuthCode, local_id: "0", ts: Math.floor(Date.now() / 1000) };
  const { query, sign } = tvSign(params);
  const res = await fetchWithTimeout(
    `https://passport.bilibili.com/x/passport-tv-login/qrcode/poll?${query}&sign=${sign}`,
    { method: "POST" },
    8000
  );
  const j = await res.json();
  switch (j.code) {
    case 0: {
      await chrome.storage.local.set({
        accessKey: j.data.access_token,
        refreshToken: j.data.refresh_token,
        tvMid: j.data.mid,
        tvExpiresAt: Date.now() + (j.data.expires_in || 15552000) * 1000,
      });
      await chrome.storage.local.remove("tvAuthCode");
      return { status: "ok", mid: j.data.mid };
    }
    case 86039: return { status: "waiting_scan" };
    case 86090: return { status: "waiting_confirm" };
    case 86038: return { status: "expired" };
    default: return { status: "error", code: j.code, message: j.message };
  }
}

// ------------------------- 会话状态 -------------------------

async function getCastState() {
  return (await chrome.storage.local.get("castState")).castState || null;
}
async function setCastState(st) {
  if (st) await chrome.storage.local.set({ castState: st });
  else await chrome.storage.local.remove("castState");
}

// ------------------------- Port：扫描进度推送 -------------------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "discover") return;
  port.onMessage.addListener(async (msg) => {
    if (!msg || msg.type !== "discover") return;
    const onProgress = (text) => {
      try { port.postMessage({ type: "scanProgress", text }); } catch (_) {}
    };
    try {
      const result = await discoverDevices(msg.forceRescan === true, onProgress);
      port.postMessage({ type: "scanResult", data: result });
    } catch (e) {
      try {
        port.postMessage({ type: "scanResult", data: { ok: false, error: String((e && e.message) || e) } });
      } catch (_) {}
    }
  });
});

// ------------------------- 消息路由 -------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case "discover": {
          // 用 Port 推送扫描进度（SW → content）
          const port = msg._port || null;
          const onProgress = port
            ? (text) => { try { port.postMessage({ type: "scanProgress", text }); } catch (_) {} }
            : null;
          const { devices, fromCache } = await discoverDevices(msg.forceRescan === true, onProgress);
          // 后台异步验证缓存设备仍在线（不阻塞响应）
          if (fromCache) {
            (async () => {
              const alive = [];
              for (const d of devices) {
                const fresh = await probeRenderer(d.ip, d.port);
                if (fresh) alive.push(fresh);
              }
              if (alive.length !== devices.length) {
                await saveSettings({ cachedDevices: alive });
              }
            })();
          }
          sendResponse({ ok: true, devices, fromCache });
          break;
        }
        case "probeOne": {
          const [ip, portStr] = String(msg.target || "").split(":");
          const dev = await probeRenderer(ip, parseInt(portStr, 10) || 49152);
          sendResponse({ ok: !!dev, device: dev });
          if (dev) {
            const s = await getSettings();
            const list = (s.cachedDevices || []).filter((d) => d.udn !== dev.udn);
            await saveSettings({ cachedDevices: [...list, dev], subnetHint: ip.split(".").slice(0, 3).join(".") });
          }
          break;
        }
        case "resolvePlayUrl": {
          try {
            const { bvid, cid } = msg;
            const r = await resolveStream(bvid, cid);
            sendResponse({ ok: true, ...r });
          } catch (e) {
            sendResponse({ ok: false, error: String(e.message || e) });
          }
          break;
        }
        case "cast": {
          const { device, mediaUrl, title, seekTo } = msg;
          await dlnaSetUriAndPlay(device, mediaUrl, title);
          if (seekTo && /^\d\d:\d\d:\d\d$/.test(seekTo)) await dlnaSeek(device, seekTo);
          await setCastState({ device, mediaUrl, title, paused: false, startedAt: Date.now() });
          sendResponse({ ok: true });
          break;
        }
        case "control": {
          const st = await getCastState();
          if (!st) return sendResponse({ ok: false, error: "当前没有投屏会话" });
          const action = msg.action;
          if (action === "pause") { await dlnaPause(st.device); st.paused = true; }
          else if (action === "play") { await dlnaPlay(st.device); st.paused = false; }
          else if (action === "toggle") {
            if (st.paused) { await dlnaPlay(st.device); st.paused = false; }
            else { await dlnaPause(st.device); st.paused = true; }
          } else if (action === "stop") {
            try { await dlnaStop(st.device); } finally { await setCastState(null); }
            return sendResponse({ ok: true });
          } else if (action === "seek") {
            await dlnaSeek(st.device, msg.value);
          } else {
            return sendResponse({ ok: false, error: `未知操作 ${action}` });
          }
          await setCastState(st);
          sendResponse({ ok: true });
          break;
        }
        case "position": {
          const st = await getCastState();
          if (!st) return sendResponse({ ok: false, error: "no session" });
          sendResponse({ ok: true, ...(await dlnaGetPosition(st.device)) });
          break;
        }
        case "tvLoginStart": {
          try { sendResponse({ ok: true, ...(await tvLoginStart()) }); }
          catch (e) { sendResponse({ ok: false, error: String(e.message || e) }); }
          break;
        }
        case "tvLoginPoll": {
          sendResponse({ ok: true, ...(await tvLoginPoll()) });
          break;
        }
        case "getLoginState": {
          const { accessKey, tvMid } = await chrome.storage.local.get(["accessKey", "tvMid"]);
          sendResponse({ ok: true, loggedIn: !!accessKey, mid: tvMid || null });
          break;
        }
        case "logout": {
          await chrome.storage.local.remove(["accessKey", "refreshToken", "tvMid", "tvExpiresAt"]);
          sendResponse({ ok: true });
          break;
        }
        case "saveSettings": {
          sendResponse({ ok: true, settings: await saveSettings(msg.patch || {}) });
          break;
        }
        case "getSettings": {
          sendResponse({ ok: true, settings: await getSettings() });
          break;
        }
        case "getState": {
          sendResponse({ ok: true, castState: await getCastState() });
          break;
        }
        case "ping": {
          // 版本握手：content script 检测 SW 是否为配套版本
          sendResponse({ ok: true, version: 2 });
          break;
        }
        default:
          sendResponse({ ok: false, error: `unknown msg type ${msg.type}` });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
    }
  })();
  return true;
});
