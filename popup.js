// popup：投屏控制台（扩展页面上下文 —— LNA 权限已授予，局域网 fetch 可用）
// 职责：扫描设备、接收悬浮球的投屏请求、SOAP 控制
// 注意：popup.html 引入了 dlna.js，所以本文件可直接调用 dlna* 函数
const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const out = $("out");

function log(msg) {
  out.style.display = "block";
  out.textContent += (out.textContent ? "\n" : "") + msg;
  out.scrollTop = out.scrollHeight;
}
function setStatus(t) { statusEl.textContent = t; }

const DLNA_LIB_VERSION = "2.4-urlfix"; // 每次改 dlna.js 记得同步版本号

// ------------------------- 权限状态 -------------------------
{
  const tag = $("permState");
  const orig = tag.textContent;
  tag.textContent = `dlna:${DLNA_LIB_VERSION.split("-")[0]} ${orig}`;
}
async function queryPerm() {
  try {
    const st = await navigator.permissions.query({ name: "local-network" });
    const tag = $("permState");
    tag.textContent = "LNA: " + st.state;
    tag.className = "tag " + st.state;
    return st.state;
  } catch (_) {
    $("permState").textContent = "无LNA限制";
    return "granted";
  }
}
queryPerm();

$("openSettings").onclick = () =>
  chrome.tabs.create({ url: `chrome://settings/content/siteDetails?site=${encodeURIComponent(chrome.runtime.getURL(""))}` });

// ------------------------- 授权按钮（并发对照实验） -------------------------
$("btnGrant").onclick = async () => {
  out.style.display = "block";
  out.textContent = "";
  const url = "http://192.168.3.81:49152/description.xml";
  log("== 实验1: 单发 ==");
  try {
    const t0 = performance.now();
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    log(`✅ 单发 ${Math.round(performance.now() - t0)}ms`);
  } catch (e) { log(`❌ 单发失败: ${e.message}`); }

  log("== 实验2: 8 并发（8个不同IP，含真实设备）==");
  const ips8 = ["192.168.3.81", "192.168.3.1", "192.168.3.2", "192.168.3.3",
                "192.168.3.4", "192.168.3.5", "192.168.3.6", "192.168.3.7"];
  try {
    const t0 = performance.now();
    const rs = await Promise.allSettled(ips8.map((ip) =>
      fetch(`http://${ip}:49152/description.xml`, { signal: AbortSignal.timeout(2500) })));
    const ok = rs.filter((r) => r.status === "fulfilled" && r.value.ok).length;
    log(`${ok}/8 成功 (${Math.round(performance.now() - t0)}ms)`);
  } catch (e) { log("❌ " + e.message); }

  log("== 实验3: 64 并发（设备IP混在第一批末尾）==");
  const ips64 = [];
  for (let i = 1; i <= 63; i++) ips64.push(`192.168.3.${i}`);
  ips64.push("192.168.3.81"); // 第64个 = 真实设备
  try {
    const t0 = performance.now();
    const rs = await Promise.allSettled(ips64.map((ip) =>
      fetch(`http://${ip}:49152/description.xml`, { signal: AbortSignal.timeout(2500) })));
    const ok = rs.filter((r) => r.status === "fulfilled" && r.value.ok).length;
    log(`${ok}/64 成功 (${Math.round(performance.now() - t0)}ms)`);
    log(ok >= 1 ? "→ 并发可行！扫描 bug 在别处" : "→ 高并发被 Chrome 限制！需要降并发/改串行");
  } catch (e) { log("❌ " + e.message); }
  log("\n把结果发开发者");
};

// ------------------------- 直连探测（单发请求，秒出，最可靠） -------------------------
$("btnDirect").onclick = async () => {
  const ip = ($("directIp").value || "").trim();
  if (!ip) { setStatus("请输入设备 IP"); return; }
  setStatus(`直连探测 ${ip}:49152 …`);
  try {
    const dev = await dlnaProbeRenderer(ip, 49152);
    if (dev) {
      if (!devices.some((d) => d.udn === dev.udn)) devices.push(dev);
      renderDevices();
      setStatus(`✅ 已连接: ${dev.name}`);
      // 永久缓存 + 网段记忆（下次自动置顶）
      const { settings } = await chrome.storage.local.get("settings");
      const s = settings || {};
      const cached = [...(s.cachedDevices || []).filter((d) => d.udn !== dev.udn), dev];
      await chrome.storage.local.set({
        settings: {
          ...s,
          cachedDevices: cached,
          subnetHint: ip.split(".").slice(0, 3).join("."),
          manualDevices: s.manualDevices ? s.manualDevices + " " + ip : ip,
        },
      });
      log(`✅ 已连接 ${dev.name}（已缓存，下次打开秒出）`);
    } else {
      setStatus(`❌ ${ip} 上没有 DLNA 设备（确认投影仪开机、DLNA 开启）`);
    }
  } catch (e) {
    setStatus("❌ " + e.message);
  }
};

// ------------------------- 本机局域网 IP 检测（WebRTC ICE） -------------------------
// 通过 ICE 候选拿到本机局域网 IP（如 192.168.3.49），从而精确知道该扫哪个网段。
// Chrome 会对非同源暴露做 mDNS 混淆（xxxx.local），需要 host 候选类型过滤 + 正则提取真实 IP。
let cachedLocalIp = null;

async function detectLocalIp() {
  if (cachedLocalIp) return cachedLocalIp;
  // 先看缓存设备里记录的 IP（上次扫描成功过的网段最可信）
  try {
    const { settings } = await chrome.storage.local.get("settings");
    const cached = settings?.cachedDevices?.[0]?.ip;
    if (cached) {
      cachedLocalIp = cached;
      return cached;
    }
  } catch (_) {}

  // WebRTC ICE 收集
  return new Promise((resolve) => {
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: [] });
    } catch (_) {
      resolve(null);
      return;
    }
    pc.createDataChannel("probe");
    const finish = (ip) => {
      try { pc.close(); } catch (_) {}
      if (ip) cachedLocalIp = ip;
      resolve(ip || null);
    };
    const timer = setTimeout(() => finish(null), 3000);
    pc.onicecandidate = (evt) => {
      if (!evt.candidate) return;
      const c = evt.candidate.candidate;
      // host 候选形如 "candidate:... typ host"，地址在第一个字段附近；
      // mDNS 混淆地址形如 xxxx-xxxx-xxxx.local，需排除
      const m = c.match(/(\d+\.\d+\.\d+\.\d+)/);
      if (m && !/\.local/.test(c)) {
        const ip = m[1];
        // 只要私网地址
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip)) {
          clearTimeout(timer);
          finish(ip);
        }
      }
    };
    pc.createOffer()
      .then((offer) => pc.setLocalDescription(offer))
      .catch(() => { clearTimeout(timer); finish(null); });
  });
}

// ------------------------- 设备扫描（页面上下文，权限已通） -------------------------
let devices = [];

$("btnScan").onclick = async () => {
  const { settings } = await chrome.storage.local.get("settings");
  const s = settings || {};
  setStatus("检测本机局域网地址…");
  devices = [];
  renderDevices();

  // 核心：先拿本机局域网 IP，只扫本机所在网段（不再盲猜常见网段）
  const localIp = await detectLocalIp();
  if (localIp) {
    const myPrefix = localIp.split(".").slice(0, 3).join(".");
    setStatus(`本机 ${localIp}，扫描 ${myPrefix}.x …`);
  } else {
    setStatus("未能检测本机IP，将按常见网段扫描…");
  }

  const t0 = performance.now();
  const r = await dlnaDiscover({
    manualDevices: s.manualDevices || "",
    subnetHint: localIp ? localIp.split(".").slice(0, 3).join(".") : (s.subnetHint || ""),
    lastGoodSubnet: localIp ? localIp.split(".").slice(0, 3).join(".") : (s.lastGoodSubnet || ""),
    onlyHint: !!localIp, // 本机网段只扫这一个，不撒网猜常见网段
    onProgress: setStatus,
  });
  devices = r.devices;
  setStatus(`发现 ${devices.length} 台（${Math.round(performance.now() - t0)}ms）`);
  // 缓存
  const patch = {};
  if (r.goodSubnet) patch.lastGoodSubnet = r.goodSubnet;
  if (devices.length) patch.cachedDevices = devices;
  if (Object.keys(patch).length) {
    const cur = s || {};
    await chrome.storage.local.set({ settings: { ...cur, ...patch } });
  }
  renderDevices();

  // 若有待投屏请求（悬浮球触发），自动投到第一台
  const { pendingCast } = await chrome.storage.local.get("pendingCast");
  if (pendingCast && devices.length) {
    await doCast(devices[0], pendingCast);
    await chrome.storage.local.remove("pendingCast");
  }
};

function renderDevices() {
  const list = $("deviceList");
  list.innerHTML = devices.length
    ? devices.map((d, i) =>
        `<div class="device" data-i="${i}"><b>${escapeHtml(d.name)}</b> <span class="hint">${escapeHtml(d.ip)}</span></div>`
      ).join("")
    : `<div class="hint" style="padding:4px 0;">未发现设备</div>`;
  list.querySelectorAll(".device").forEach((el) => {
    el.onclick = async () => {
      const d = devices[Number(el.dataset.i)];
      setStatus(`连接 ${d.ip}…`);
      // controlURL 每次现拼（旧缓存可能带坏 URL）；重新探测也是在线性验证
      const fresh = d.controlURL ? d : await dlnaProbeRenderer(d.ip, d.port || 49152);
      if (!fresh) {
        setStatus(`❌ ${d.ip} 现在不在线（投影仪关了或 DLNA 关了）`);
        return;
      }
      // 更新缓存为新鲜数据
      const idx = devices.findIndex((x) => x.udn === fresh.udn);
      if (idx >= 0) devices[idx] = fresh;
      const { settings } = await chrome.storage.local.get("settings");
      const s = settings || {};
      await chrome.storage.local.set({ settings: { ...s, cachedDevices: devices } });
      castFromActiveTab(fresh);
    };
  });
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ------------------------- 投屏 -------------------------
// 直接从活动标签页的 URL 解析 BV 号 + 分P，无需页面内脚本
async function castFromActiveTab(device) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/bilibili\.com\/video\//.test(tab.url || "")) {
    setStatus("请先在 B站视频页打开本面板");
    return;
  }
  const m = (tab.url || "").match(/\/video\/(BV[0-9A-Za-z]{10})(?:\/?\?p=(\d+))?/);
  if (!m) {
    setStatus("无法从 URL 解析 BV 号: " + tab.url.slice(0, 60));
    return;
  }
  const bvid = m[1];
  const page = parseInt(m[2] || "1", 10) || 1;
  setStatus(`读取 ${bvid} P${page} 信息…`);
  // 经 background 调 view 接口拿 cid（SW 有 bilibili host_permissions，且带页面 Cookie 不行——popup 的 fetch 才带；
  // 但 view 接口免登录可用，直接在 popup 里 fetch 最简单）
  try {
    const vres = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
      credentials: "include",
    });
    const vj = await vres.json();
    if (vj.code !== 0 || !vj.data) throw new Error(`view接口 ${vj.code}: ${vj.message}`);
    const pages = vj.data.pages || [];
    const pg = pages.find((p) => p.page === page) || pages[0];
    if (!pg || !pg.cid) throw new Error("无 cid");
    const meta = {
      bvid,
      cid: pg.cid,
      title: pages.length > 1 ? `${vj.data.title} P${pg.page} ${pg.part}` : vj.data.title,
    };
    await doCast(device, meta);
  } catch (e) {
    setStatus("❌ " + e.message);
  }
}

async function doCast(device, meta) {
  try {
    setStatus("解析直链…");
    const { ok, url, title, qualityLabel, error } = await chrome.runtime.sendMessage({
      type: "resolvePlayUrl", bvid: meta.bvid, cid: meta.cid,
    });
    if (!ok) throw new Error(error || "解析失败");
    setStatus(`推送 ${qualityLabel} 到 ${device.name}…`);
    await dlnaSetUriAndPlay(device, url, title || meta.title);
    setStatus(`✅ 已投屏到 ${device.name}（${qualityLabel}）`);
    log(`✅ 投屏成功: ${title}\n  设备: ${device.name} (${device.ip})\n  画质: ${qualityLabel}\n  现在可以关闭电脑`);
  } catch (e) {
    setStatus("❌ " + e.message);
    log("投屏失败: " + e.message);
  }
}

// ------------------------- 诊断 -------------------------
$("btnDiag").onclick = async () => {
  out.style.display = "block";
  out.textContent = "";
  await queryPerm();
  const { swDiagLog, swErrors } = await chrome.storage.local.get(["swDiagLog", "swErrors"]);
  log("== SW 扫描诊断（应无内容——扫描已迁到页面/popup）==");
  for (const d of (swDiagLog || []).slice(0, 6)) log(`[${d.at}] ${d.msg}`);
  log("\n== SW 未捕获错误 ==");
  for (const e of (swErrors || []).slice(0, 5)) log(`[${e.at}] ${e.context}: ${e.message}`);
  log("\n提示：点「扫描设备」后若失败，本框会显示 popup 自身的错误");
};

$("btnErr").onclick = $("btnDiag").onclick;

// ------------------------- 悬浮球的投屏请求 -------------------------
// content script 把 {bvid, cid, title} 写进 storage.pendingCast 并打开 popup，
// popup 打开时若有待投屏请求则自动扫描+投第一台
(async () => {
  const { pendingCast } = await chrome.storage.local.get("pendingCast");
  if (pendingCast) {
    setStatus("检测到投屏请求: " + (pendingCast.title || pendingCast.bvid));
  }
  // 打开面板时先显示缓存的设备（不扫描，秒出）；点击时用其 IP 重新探测（URL 现拼，避免旧缓存坏 URL）
  const { settings } = await chrome.storage.local.get("settings");
  const s = settings || {};
  if (s.cachedDevices && s.cachedDevices.length) {
    devices = s.cachedDevices.map((d) => ({ ...d, controlURL: "" })); // 清掉旧 URL，点击时重探
    renderDevices();
    setStatus("已缓存的设备（点击即投）");
  }
  // 有待投请求时才自动扫描
  if (pendingCast) $("btnScan").click();
})();
