"use strict";

// Repository-hygiene checks that keep the DX guardrails from silently
// regressing: version consistency, nested spec discovery, CI hardening and a
// Docker build context that stays free of secrets and dev-only trees.

var test = require("tap").test;
var fs = require("fs");
var path = require("path");

var root = path.join(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

test("readme title matches the package version", function (t) {
  var pkg = JSON.parse(read("package.json"));
  var readme = read("readme.md");
  var majorMinor = pkg.version.split(".").slice(0, 2).join(".");
  t.match(
    readme.split("\n")[0],
    new RegExp("^# Ibossbad v" + majorMinor.replace(/\./g, "\\.") + "\\b"),
    "the readme H1 advertises the current major.minor version"
  );
  t.end();
});

test("test-spec discovers specs in nested directories", function (t) {
  var pkg = JSON.parse(read("package.json"));
  t.match(
    pkg.scripts["test-spec"],
    /test\/\*\*\/\*spec\.js/,
    "the glob is recursive and quoted so the shell does not expand it"
  );
  t.end();
});

test("CI workflow is least-privilege and cancels superseded runs", function (t) {
  var workflow = read(".github/workflows/node.js.yml");
  t.match(
    workflow,
    /permissions:\s*\n\s*contents: read/,
    "explicit read-only permissions"
  );
  t.match(
    workflow,
    /concurrency:\s*\n\s*group:/,
    "a concurrency group is configured"
  );
  t.match(
    workflow,
    /cancel-in-progress: true/,
    "superseded runs are cancelled"
  );
  t.match(
    workflow,
    /npm audit --omit=dev --audit-level=moderate/,
    "the production dependency audit gate is still present"
  );
  t.end();
});

test("Docker build context excludes secrets and dev-only trees", function (t) {
  var dockerignore = read(".dockerignore");
  [".env", "node_modules", ".git", "test", "docs"].forEach(function (entry) {
    t.match(
      dockerignore,
      new RegExp("^" + entry.replace(/\./g, "\\.") + "$", "m"),
      entry + " is excluded from the image build context"
    );
  });
  t.match(dockerignore, /^!\.env\.example$/m, ".env.example stays available");

  var dockerfile = read("Dockerfile");
  t.match(
    dockerfile,
    /^COPY package\.json package-lock\.json/m,
    "the image installs dependencies from the manifests before copying sources"
  );
  t.notMatch(
    dockerfile,
    /^COPY\s+\.\s/m,
    "the image does not blindly copy the whole working tree"
  );
  t.match(dockerfile, /^USER node$/m, "the container runs as a non-root user");
  t.end();
});

test("the service worker control channel rejects non-shell senders", function (t) {
  var sw = read("public/sw.js");
  t.match(
    sw,
    /function isShellClient\(/,
    "the worker has a sender check for control messages"
  );
  t.match(
    sw,
    /CONTROL_MESSAGE_TYPES/,
    "state-changing commands are enumerated"
  );
  t.notMatch(
    sw,
    /telemetryChannel\.addEventListener\("message", function \(ev\) \{\s*handleControlMessage\(ev\.data/,
    "the unauthenticated BroadcastChannel no longer forwards control commands"
  );
  t.end();
});

test("admin panel does not replay the admin password on every request", function (t) {
  var panel = read("public/admin-panel.js");
  t.notMatch(
    panel,
    /"X-Admin-Password":\s*cachedAdminSecret/,
    "no request sends the cached admin password as a header"
  );
  t.match(
    panel,
    /serverCannotReachCloud\(\)/,
    "the password is only retained when the server cannot reach Supabase"
  );
  t.end();
});

test("bundled Supabase schema keeps its abuse guards", function (t) {
  var schema = read("supabase/schema.sql");

  t.match(
    schema,
    /raise exception 'admin store not initialized'/,
    "the save RPC refuses to run against an unseeded store"
  );
  t.match(
    schema,
    /length\(p_new_secret\) < 12/,
    "rotation enforces the server's 12-character minimum"
  );
  t.match(
    schema,
    /ibossbad_admin_state_size check \(pg_column_size\(state\) <= 2097152\)/,
    "the admin state row is size-capped"
  );
  t.match(
    schema,
    /ibossbad_access_logs_sizes check/,
    "access-log columns are length-capped"
  );
  t.match(
    schema,
    /ibossbad_user_data_sizes check/,
    "per-user rows are size-capped"
  );
  t.match(
    schema,
    /left\(e->>'target_url', 2048\)/,
    "oversized log fields are truncated instead of failing the batch"
  );
  t.match(
    schema,
    /on conflict \(id\) do nothing/,
    "the header documents the one-time seeding statement"
  );
  t.notMatch(
    schema,
    /create policy[^;]*ibossbad_admin_state/i,
    "the admin tables still have no client-facing RLS policies"
  );
  t.end();
});

test("the Supabase guide documents the required seeding step", function (t) {
  var guide = read("docs/supabase-setup.md");
  t.match(
    guide,
    /### 2b\. Seed the admin store \(required\)/,
    "step 2b exists"
  );
  t.match(
    guide,
    /ibossbad_hash_secret\('YOUR_ADMIN_PASSWORD'\)/,
    "the guide shows the seeding statement"
  );
  t.match(guide, /at least 12 characters/, "the password policy is documented");
  t.match(
    guide,
    /serverReachable === false/,
    "the browser fallback rule is documented"
  );
  t.end();
});
