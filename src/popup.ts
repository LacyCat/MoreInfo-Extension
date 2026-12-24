import { HANDLE_RE } from "./api.js";
import { DEFAULT_SETTINGS, HANDLE_OVERRIDE_KEY, SETTINGS_KEY } from "./types.js";
import type { AuthMessage, AuthStatus, Result, Settings } from "./types.js";

const input = document.getElementById("handle") as HTMLInputElement;
const status = document.getElementById("status") as HTMLDivElement;

function setStatus(text: string, kind: "" | "ok" | "error" = ""): void {
  status.textContent = text;
  status.className = kind;
}

async function reloadActiveTab(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) await chrome.tabs.reload(tab.id);
  } catch {
    // 새로고침에 실패해도 저장은 된 상태 → 직접 새로고침하면 됨
  }
}

async function save(): Promise<void> {
  const value = input.value.trim();

  if (value === "") {
    await chrome.storage.local.remove(HANDLE_OVERRIDE_KEY);
    setStatus("보정을 해제했어요. 사이트에서 읽은 아이디를 써요.", "ok");
    void reloadActiveTab();
    return;
  }
  if (!HANDLE_RE.test(value)) {
    setStatus("영문, 숫자, _ 만 쓸 수 있어요 (30자 이하).", "error");
    return;
  }

  await chrome.storage.local.set({ [HANDLE_OVERRIDE_KEY]: value });
  setStatus(`이제 모든 요청이 ${value}(으)로 가요.`, "ok");
  void reloadActiveTab();
}

async function init(): Promise<void> {
  try {
    const stored = (await chrome.storage.local.get(HANDLE_OVERRIDE_KEY))[HANDLE_OVERRIDE_KEY];
    if (typeof stored === "string" && HANDLE_RE.test(stored)) input.value = stored;
  } catch {
    // 못 읽으면 빈 칸으로 시작
  }
  input.focus();
}

/* ---------------- 로그인 ---------------- */

const authText = document.getElementById("auth-text") as HTMLParagraphElement;
const authButton = document.getElementById("auth-button") as HTMLButtonElement;
let loggedIn = false;

async function sendAuth(type: AuthMessage["type"]): Promise<void> {
  authButton.disabled = true;
  try {
    const res = (await chrome.runtime.sendMessage({ type } satisfies AuthMessage)) as
      | Result<AuthStatus>
      | undefined;
    if (res?.ok) {
      loggedIn = res.data.loggedIn;
      authText.textContent = loggedIn
        ? `${res.data.handle ?? "솔브닥 계정"}(으)로 로그인했어요.`
        : (res.data.error ?? "로그인하면 API를 훨씬 넉넉하게 쓸 수 있어요.");
    } else {
      authText.textContent = res?.message ?? "로그인 상태를 확인하지 못했어요.";
    }
  } catch {
    authText.textContent = "로그인 상태를 확인하지 못했어요.";
  }
  authButton.textContent = loggedIn ? "로그아웃" : "솔브닥으로 로그인";
  authButton.disabled = false;
}

authButton.addEventListener("click", () => void sendAuth(loggedIn ? "AUTH_LOGOUT" : "AUTH_LOGIN"));
void sendAuth("AUTH_STATUS");

/* ---------------- 설정 ---------------- */

const checkboxes = Array.from(
  document.querySelectorAll<HTMLInputElement>("input[type=checkbox][data-setting]")
);
const settingOf = (box: HTMLInputElement): keyof Settings => box.dataset.setting as keyof Settings;

async function initSettings(): Promise<void> {
  let stored: Partial<Settings> = {};
  try {
    stored =
      ((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as Partial<Settings> | undefined) ?? {};
  } catch {
    // 못 읽으면 기본값
  }
  for (const box of checkboxes) {
    box.checked = stored[settingOf(box)] ?? DEFAULT_SETTINGS[settingOf(box)];
    box.disabled = false;
    box.addEventListener("change", () => void saveSettings());
  }
}

async function saveSettings(): Promise<void> {
  const next = { ...DEFAULT_SETTINGS };
  for (const box of checkboxes) next[settingOf(box)] = box.checked;
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  void reloadActiveTab();
}

void initSettings();

input.addEventListener("change", () => void save());

void init();