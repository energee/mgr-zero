import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

/** Every flow uses a fresh staff session on the caller's already-running local app. */
export function localApp(flow: string, base = process.argv[2]) {
  assert(base, "Pass the URL printed by this worktree's next dev server");
  const url = new URL(base);
  assert.equal(url.protocol, "http:", "Local HTTP dev server only");
  assert(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Local app only; hosted browser runs are refused");
  const origin = url.origin;
  const branch = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim().replaceAll("/", "-");
  const session = `${branch}-${flow}-${process.pid}`;
  let started = false;

  function browser(...args: string[]) {
    started = args[0] !== "close";
    const response = JSON.parse(execFileSync("bunx", ["agent-browser", "--session", session, ...args, "--json"], { encoding: "utf8", timeout: 60000 }));
    assert(response.success, response.error);
    return response.data;
  }
  function wait(expression: string) {
    browser("wait", "--fn", `Boolean(${expression})`);
  }
  function open(path: string) {
    assert(path.startsWith("/") && !path.startsWith("//"), "Use a path on this local app");
    browser("open", `${origin}${path}`);
  }
  function signIn(path = "/", account: "admin" | "superadmin" = "admin") {
    const email = account === "superadmin" ? process.env.MGR_E2E_SUPERADMIN_EMAIL : process.env.MGR_E2E_STAFF_EMAIL ?? "demo-admin@mgr.local";
    const password = account === "superadmin" ? process.env.MGR_E2E_SUPERADMIN_PASSWORD : process.env.MGR_E2E_STAFF_PASSWORD ?? "dev-password-1";
    assert(email && password, "Restricted journeys require an existing authorized local account via MGR_E2E_SUPERADMIN_EMAIL and MGR_E2E_SUPERADMIN_PASSWORD");
    open("/login");
    browser("find", "label", "Email", "fill", email);
    browser("find", "label", "Password", "fill", password);
    browser("find", "role", "button", "click", "--name", "Sign in", "--exact");
    wait("location.pathname !== '/login'");
    open(path);
    wait("document.querySelector('[data-mgr-page-scroll]')");
  }
  function close() {
    if (started) browser("close");
  }
  return { browser, wait, open, signIn, close, origin };
}
