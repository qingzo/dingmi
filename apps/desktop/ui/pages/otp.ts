// 主窗口的 2FA 页（需求-1.x 第 46 节，design/ui/u21-2fa.html ④）：看全部、点卡片复制、置顶、改名、拖顺序、删除（进回收站）、添加。
// 平时在快捷框里用（flash.ts）。验证码在 Rust 算（otp.rs），这里只拿算好的，不碰密钥（加的时候粘进来的除外）
import { api, errText, type NewOtp, type OtpFound, type OtpView } from "../lib/api";
import { icon, type IconName } from "@shared/icons";
import { $, $$, esc, hotkeyText } from "@shared/util";
import { fmtCode, OTP_SOON_MS, otpRing, otpTile } from "@shared/otp";
import qrcode from "qrcode-generator";
import { armed, hideModal, hooks, S } from "./main-state";
import { dialog } from "./settings-ui";
import { T } from "../text/otp";

const I = (n: IconName) => icon(n);
/** 置顶的在前，再按手排的顺序（Rust 排好的） */
let list: OtpView[] = [];
/** 读列表的时候（倒计时从这时算起） */
let at = 0;
/** 电脑时间比服务器快几秒（慢是负的），没对过是 null */
let clockOff: number | null = null;
/** 正在改名的那张 */
let renaming: number | null = null;
let dragId: number | null = null;
/** 点过「知道了」的提示，只记在这台电脑的这个窗口里 */
const TIP_OFF = "otp-tip-off";

const leftOf = (o: OtpView) => o.left_ms - (Date.now() - at);
const tipOff = () => {
  try {
    return localStorage.getItem(TIP_OFF) === "1";
  } catch {
    return false;
  }
};

/** 读一遍：打开这一页、数据变了（别的电脑同步来的也是）、有验证码过期了 */
export async function loadOtp() {
  try {
    const r = await api.listOtps();
    list = r.items;
    clockOff = r.clock_off;
    at = Date.now();
  } catch {
    list = [];
  }
  $("#n-otp").textContent = list.length ? String(list.length) : "";
  if (S.view === "otp") paintOtp();
}

function card(o: OtpView) {
  if (renaming === o.id) {
    return `<div class="oc edit" data-oc="${o.id}">${otpTile(o.name, "lg")}<div class="m">
      <input class="field" id="or-name" value="${esc(o.name)}" maxlength="40" placeholder="${esc(T.namePh)}" aria-label="${esc(T.name)}">
      <input class="field" id="or-acct" value="${esc(o.acct)}" maxlength="80" placeholder="${esc(T.acctPh)}" aria-label="${esc(T.acct)}"></div>
      <span class="eacts"><button class="btn sm pri" data-osave>${esc(T.save)}</button><button class="btn sm ghost" data-ocancel>${esc(T.cancel)}</button></span></div>`;
  }
  const left = leftOf(o);
  const soon = left <= OTP_SOON_MS;
  const btn = (k: string, ic: IconName, tip: string, cls = "") =>
    `<button class="btn sm ghost icon${cls}" data-${k} title="${esc(tip)}" aria-label="${esc(tip)}">${I(ic)}</button>`;
  return `<div class="oc" data-oc="${o.id}" draggable="true">${otpTile(o.name, "lg")}<div class="m"><div class="nm">${esc(o.name)}${o.pinned ? I("pin") : ""}</div><div class="ac">${esc(o.acct)}</div></div>
    <span class="code${soon ? " soon" : ""}" data-c>${fmtCode(o.code)}</span><span class="rg" data-rg>${otpRing(left, o.period, 24)}</span>
    <span class="hacts">${btn("opin", o.pinned ? "pin-off" : "pin", o.pinned ? T.unpin : T.pin)}${btn("oren", "pencil", T.rename)}${btn("okey", "key-round", T.showKey)}${btn("odel", "trash-2", T.del, " danger")}</span></div>`;
}

export function paintOtp() {
  $("#otp-sub").textContent = list.length ? T.count(list.length) : "";
  const ban = $("#otp-banner");
  if (clockOff !== null && Math.abs(clockOff) >= 30) {
    ban.className = "banner warn";
    ban.innerHTML = `${I("clock-alert")}<span>${esc(T.clock(clockOff))}</span>`;
    ban.hidden = false;
  } else if (list.length && !tipOff()) {
    const hk = S.settings?.hk_otp ? hotkeyText(S.settings.hk_otp) : "";
    ban.className = "banner info";
    ban.innerHTML = `${I("info")}<span>${esc(T.tip(hk))}</span><button class="btn sm ghost" data-otip>${esc(T.gotIt)}</button>`;
    ban.hidden = false;
  } else ban.hidden = true;
  $("#otp-list").innerHTML = list.length
    ? list.map(card).join("")
    : `<div class="otp-empty">${I("shield-check")}<b>${esc(T.empty)}</b><span>${esc(T.emptySub)}</span></div>`;
  if (renaming !== null) {
    const inp = $<HTMLInputElement>("#or-name");
    inp?.focus();
    inp?.select();
  }
}

// 每秒：倒计时圈走一格，最后 5 秒变橙色；有验证码过期了重新读
setInterval(() => {
  if (S.view !== "otp" || !list.length) return;
  if (list.some((o) => leftOf(o) <= 0)) return void loadOtp();
  for (const el of $$<HTMLElement>("#otp-list [data-oc]")) {
    const o = list.find((x) => x.id === Number(el.dataset.oc));
    const rg = el.querySelector("[data-rg]");
    if (!o || !rg) continue;
    rg.innerHTML = otpRing(leftOf(o), o.period, 24);
    el.querySelector("[data-c]")?.classList.toggle("soon", leftOf(o) <= OTP_SOON_MS);
  }
}, 1000);

const byId = (el: HTMLElement) => list.find((o) => o.id === Number(el.closest<HTMLElement>("[data-oc]")?.dataset.oc));

async function saveRename() {
  const o = list.find((x) => x.id === renaming);
  if (!o) return;
  try {
    await api.renameOtp(o.id, $<HTMLInputElement>("#or-name").value, $<HTMLInputElement>("#or-acct").value);
    renaming = null;
    await loadOtp();
  } catch (err) {
    hooks.say(T.fail(errText(err)));
  }
}

$("#otp-banner").addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-otip]")) return;
  try {
    localStorage.setItem(TIP_OFF, "1");
  } catch {
    /* 存不了就只管这一次 */
  }
  $("#otp-banner").hidden = true;
});

$("#otp-list").addEventListener("click", async (e) => {
  const el = e.target as HTMLElement;
  const o = byId(el);
  if (!o) return;
  if (el.closest("[data-osave]")) return saveRename();
  if (el.closest("[data-ocancel]")) {
    renaming = null;
    return paintOtp();
  }
  if (el.closest(".oc.edit")) return;
  if (el.closest("[data-oren]")) {
    renaming = o.id;
    return paintOtp();
  }
  if (el.closest("[data-okey]")) return askKey(o);
  try {
    const pin = el.closest("[data-opin]");
    const del = el.closest<HTMLElement>("[data-odel]");
    if (pin) {
      await api.pinOtp(o.id, !o.pinned);
      hooks.say(o.pinned ? T.unpinned(o.name) : T.pinned(o.name));
    } else if (del) {
      if (!armed(del, T.delSure)) return;
      await api.deleteOtp(o.id);
      hooks.say(T.deleted(o.name));
    } else {
      // 点卡片别处：复制验证码
      await api.copyOtp(o.id);
      hooks.say(T.copied(o.name));
    }
  } catch (err) {
    hooks.say(T.fail(errText(err)));
  }
});

// ---------- 查看密钥（需求-1.x 第 46.4 节）：先问一句；看的时候 60 秒自己关，窗口切走也关；关了不留 ----------

const KEY_SECS = 60;
let keyTimer = 0;

function askKey(o: OtpView) {
  dialog(
    `<h4>${esc(T.keyAskTitle(o.name))}</h4><p>${esc(T.keyAsk)}</p>
    <div class="acts"><button class="btn ghost" data-close>${esc(T.cancel)}</button><button class="btn pri" id="ok-go">${I("key-round")}${esc(T.keyAskGo)}</button></div>`,
  );
  $("#ok-go").onclick = () => void showKey(o);
}

/** 四个一组，好抄 */
const groups = (s: string) => s.replace(/(.{4})(?=.)/g, "$1 ");

async function showKey(o: OtpView) {
  let s: { name: string; acct: string; secret: string; uri: string };
  try {
    s = await api.otpSecret(o.id);
  } catch (err) {
    hideModal();
    return hooks.say(T.fail(errText(err)));
  }
  const q = qrcode(0, "M");
  q.addData(s.uri);
  q.make();
  const row = (label: string, value: string, uri: boolean) =>
    `<div class="okrow"><span class="okl">${esc(label)}</span><code class="okv${uri ? " uri" : ""}">${esc(uri ? value : groups(value))}</code><button class="btn sm" data-okcopy="${uri ? 1 : 0}">${I("copy")}${esc(T.keyCopy)}</button></div>`;
  dialog(
    `<h4>${esc(T.keyTitle(s.name))}${s.acct ? `<small> · ${esc(s.acct)}</small>` : ""}</h4>
    <div class="okqr">${q.createSvgTag({ cellSize: 4, margin: 2 })}</div><p class="okqt">${esc(T.keyQr)}</p>
    ${row(T.keyText, s.secret, false)}${row(T.keyUri, s.uri, true)}
    <div class="acts"><button class="btn" data-close id="ok-close">${esc(T.keyClose(KEY_SECS))}</button></div>`,
    { wide: true },
  );
  const box = $("#modal");
  box.onclick = async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-okcopy]");
    if (!b) return;
    try {
      await api.copyOtpSecret(o.id, b.dataset.okcopy === "1");
      hooks.say(T.keyCopied);
    } catch (err) {
      hooks.say(T.fail(errText(err)));
    }
  };
  // 倒计时关掉；窗口切走（失去焦点）也关
  clearInterval(keyTimer);
  let left = KEY_SECS;
  const close = () => {
    clearInterval(keyTimer);
    window.removeEventListener("blur", close);
    box.onclick = null;
    if (box.querySelector(".okqr")) hideModal();
  };
  keyTimer = window.setInterval(() => {
    left -= 1;
    const c = box.querySelector("#ok-close");
    if (!c || left <= 0) return close();
    c.textContent = T.keyClose(left);
  }, 1000);
  window.addEventListener("blur", close);
}

$("#otp-list").addEventListener("keydown", (e) => {
  if (!(e.target as HTMLElement).closest(".oc.edit") || e.isComposing) return;
  if (e.key === "Enter") {
    e.preventDefault();
    void saveRename();
  } else if (e.key === "Escape") {
    e.stopPropagation();
    renaming = null;
    paintOtp();
  }
});

// 拖动换顺序：拖到哪张上面，就排在它前面
$("#otp-list").addEventListener("dragstart", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".oc[draggable]");
  if (!el || !e.dataTransfer) return;
  dragId = Number(el.dataset.oc);
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", "");
  el.classList.add("drag");
});
$("#otp-list").addEventListener("dragover", (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".oc");
  if (!el || dragId === null) return;
  e.preventDefault();
  $$(".oc.drop").forEach((x) => x !== el && x.classList.remove("drop"));
  el.classList.add("drop");
});
$("#otp-list").addEventListener("drop", async (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>(".oc");
  const from = dragId;
  dragId = null;
  $$(".oc.drop, .oc.drag").forEach((x) => x.classList.remove("drop", "drag"));
  if (!el || from === null) return;
  e.preventDefault();
  const to = Number(el.dataset.oc);
  if (to === from) return;
  const ids = list.map((o) => o.id).filter((id) => id !== from);
  ids.splice(ids.indexOf(to), 0, from);
  try {
    await api.reorderOtps(ids);
    hooks.say(T.moved);
  } catch (err) {
    hooks.say(T.fail(errText(err)));
  }
});
document.addEventListener("dragend", () => {
  dragId = null;
  $$(".oc.drop, .oc.drag").forEach((x) => x.classList.remove("drop", "drag"));
});

// ---------- 添加：粘二维码截图、粘链接或密钥、手动填 ----------

/** 粘进来认出来的（有了就加这些，不看手填的） */
let found: OtpFound | null = null;
const form = $<HTMLFormElement>("#otp-add");

/** 打开添加的面板。secret：快捷框里粘了一串密钥带过来的；mode 为 import 是「从别的验证器搬过来」 */
export function openOtpAdd(secret = "", mode: "add" | "import" = "add") {
  found = null;
  const opts = (id: string, vals: [string, string][]) => `<select class="field" id="${id}">${vals.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join("")}</select>`;
  form.innerHTML = `<div class="dh"><h4>${esc(mode === "import" ? T.importTitle : T.addTitle)}</h4><button type="button" class="btn ghost icon" data-oaclose title="${esc(T.cancel)}" aria-label="${esc(T.cancel)}">${I("x")}</button></div>
    <div class="db">
      <div class="drop" id="oa-drop" tabindex="0">${I("qr-code")}<span>${esc(mode === "import" ? T.importDrop : T.drop)}</span>${mode === "add" ? `<small>${esc(T.dropSub)}</small>` : ""}</div>
      <div class="found" id="oa-found" hidden></div>
      ${
        mode === "add"
          ? `<div class="or">${esc(T.orManual)}</div>
      <label class="fl"><span>${esc(T.name)}</span><input class="field" id="oa-name" maxlength="40" placeholder="${esc(T.namePh)}"></label>
      <label class="fl"><span>${esc(T.acct)}</span><input class="field" id="oa-acct" maxlength="80" placeholder="${esc(T.acctPh)}"></label>
      <label class="fl"><span>${esc(T.secret)}</span><input class="field mono" id="oa-secret" spellcheck="false" autocomplete="off" placeholder="${esc(T.secretPh)}" value="${esc(secret)}"></label>
      <details><summary>${esc(T.more)}</summary><div class="row3">${opts("oa-digits", [["6", T.digits(6)], ["8", T.digits(8)]])}${opts("oa-period", [["30", T.period(30)], ["60", T.period(60)]])}${opts("oa-algo", [["SHA1", "SHA1"], ["SHA256", "SHA256"], ["SHA512", "SHA512"]])}</div></details>`
          : ""
      }
      <p class="note2">${I("info")}<span>${esc(T.recovery)}</span></p>
      <p class="err" id="oa-err" hidden></p>
    </div>
    <div class="df"><button type="button" class="btn" data-oaclose>${esc(T.cancel)}</button><button type="submit" class="btn pri" id="oa-go">${esc(T.add)}</button></div>`;
  form.hidden = false;
  $<HTMLElement>(secret ? "#oa-name" : "#oa-drop").focus();
}

function closeAdd() {
  form.hidden = true;
  form.innerHTML = "";
  found = null;
}

function oaErr(msg: string) {
  const el = $("#oa-err");
  el.textContent = msg;
  el.hidden = !msg;
}

/** 认出来的列在粘贴框下面；f 为 null 时只写一句话（正在认、没认出来） */
function showFound(f: OtpFound | null, msg = "") {
  found = f;
  const box = $("#oa-found");
  oaErr("");
  const fresh = f ? f.items.filter((x) => !x.exists).length : 0;
  box.hidden = !f && !msg;
  box.innerHTML = f
    ? `<div class="fh">${esc(T.found(f.items.length))}</div>${f.items
        .map((o) => `<div class="fr${o.exists ? " gone" : ""}">${otpTile(o.name)}<span class="t">${esc(o.name)}<small>${esc(o.acct)}</small></span>${o.exists ? `<small>${esc(T.exists)}</small>` : `<span class="code">${fmtCode(o.code)}</span>`}</div>`)
        .join("")}${f.skipped.length ? `<p class="sk">${esc(T.skipped(f.skipped))}</p>` : ""}`
    : `<p class="sk">${esc(msg)}</p>`;
  $("#oa-go").textContent = f && fresh > 1 ? T.addN(fresh) : T.add;
}

form.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("[data-oaclose]")) closeAdd();
});
form.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  closeAdd();
});

// 粘贴：截图认二维码，otpauth:// 链接认出来；在输入框里粘普通的字照常粘
form.addEventListener("paste", async (e) => {
  const el = e.target as HTMLElement;
  const file = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
  const text = e.clipboardData?.getData("text/plain").trim() ?? "";
  if (!file && (el.matches("input") || !text) && !/^otpauth/i.test(text)) return;
  e.preventDefault();
  showFound(null, T.scanning);
  try {
    const f = file ? await api.otpScan(new Uint8Array(await file.arrayBuffer())) : await api.otpRecognize(text);
    if (!f) return showFound(null, file ? T.notOtp : T.notOtpText);
    // 只有一串密钥：填进「密钥」，等着写名字
    if (f.bare) {
      const s = $<HTMLInputElement>("#oa-secret");
      if (s) s.value = f.items[0]?.secret ?? "";
      showFound(null);
      return $<HTMLInputElement>("#oa-name")?.focus();
    }
    showFound(f);
  } catch (err) {
    showFound(null, errText(err));
  }
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  let items: NewOtp[];
  if (found) {
    items = found.items.filter((x) => !x.exists).map(({ name, acct, secret, digits, period, algo }) => ({ name, acct, secret, digits, period, algo }));
    if (!items.length) return oaErr(T.added(0, found.items.length));
  } else {
    const v = (id: string) => $<HTMLInputElement>(id)?.value.trim() ?? "";
    if (!v("#oa-secret")) return oaErr(T.needSecret);
    if (!v("#oa-name")) return oaErr(T.needName);
    items = [{ name: v("#oa-name"), acct: v("#oa-acct"), secret: v("#oa-secret"), digits: Number(v("#oa-digits")) || 6, period: Number(v("#oa-period")) || 30, algo: v("#oa-algo") || "SHA1" }];
  }
  try {
    const r = await api.addOtps(items);
    closeAdd();
    hooks.say(T.added(r.ids.length, r.skipped));
  } catch (err) {
    oaErr(T.fail(errText(err)));
  }
});

$("#otp-new").addEventListener("click", () => openOtpAdd());
$("#otp-import").addEventListener("click", () => openOtpAdd("", "import"));
