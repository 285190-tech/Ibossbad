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
  t.match(
    workflow,
    /Development dependency audit \(informational\)[\s\S]*?npm audit --audit-level=moderate[\s\S]*?continue-on-error: true/,
    "development advisories are surfaced without blocking the current toolchain"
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

test("catalog contribution and provenance guidance is linked from the readme", function (t) {
  var readme = read("readme.md");
  var guide = read("docs/game-catalog.md");
  t.match(
    readme,
    /docs\/game-catalog\.md/,
    "the readme links the catalog guide"
  );
  t.match(guide, /--strict-provenance/, "strict provenance mode is documented");
  t.match(
    guide,
    /source URL only records where an image came from,[\s\S]{0,24}not whether it\s+may legally be redistributed/i,
    "the guide distinguishes provenance from redistribution permission"
  );
  t.end();
});

test("the repository documents how to report a vulnerability", function (t) {
  var security;
  try {
    security = read("SECURITY.md");
  } catch (_err) {
    t.fail("SECURITY.md is missing");
    return t.end();
  }
  t.match(
    security,
    /Report a vulnerability/,
    "the private reporting channel is named"
  );
  t.match(security, /In scope/, "the in-scope list is documented");
  t.match(security, /Out of scope/, "the out-of-scope list is documented");
  t.match(
    security,
    /docs\/security-audit-notes\.md/,
    "accepted limitations link to the audit notes instead of being re-reported"
  );
  t.match(
    read("readme.md"),
    /SECURITY\.md/,
    "the readme points at the security policy"
  );
  t.match(
    read("CONTRIBUTING.md"),
    /SECURITY\.md/,
    "contributors are told where to report a vulnerability"
  );
  t.end();
});

test("dependency updates are automated without breaking the vendor patches", function (t) {
  var dependabot = read(".github/dependabot.yml");
  t.match(dependabot, /package-ecosystem: npm/, "npm updates are tracked");
  t.match(
    dependabot,
    /package-ecosystem: github-actions/,
    "action updates are tracked"
  );
  t.match(
    dependabot,
    /dependency-name: "@mercuryworkshop\/libcurl-transport"/,
    "the byte-patched transports are held back for review"
  );
  t.match(
    dependabot,
    /dependency-name: "@mercuryworkshop\/epoxy-transport"/,
    "both byte-patched transports are held back"
  );
  t.end();
});

test("CI builds and boots the deployment image", function (t) {
  var workflow = read(".github/workflows/node.js.yml");
  t.match(
    workflow,
    /docker\/build-push-action/,
    "the Dockerfile is built on every run"
  );
  t.match(
    workflow,
    /docker inspect -f '\{\{\.State\.Health\.Status\}\}'/,
    "the image healthcheck is asserted after boot"
  );
  t.match(
    workflow,
    /curl -fsS http:\/\/127\.0\.0\.1:18080\/api\/health/,
    "the booted container answers /api/health"
  );
  t.end();
});

test("npm start loads .env without changing the bare entry point", function (t) {
  var pkg = JSON.parse(read("package.json"));
  t.match(pkg.scripts.start, /scripts\/start\.js/, "npm start uses the loader");
  t.match(
    read("Dockerfile"),
    /^CMD \["node", "server\.js"\]$/m,
    "the image still uses the bare entry point (env comes from the orchestrator)"
  );
  t.match(
    read("lib/load-env.js"),
    /if \(env\[key\] !== undefined\) return;/,
    "existing environment variables are never overwritten"
  );
  t.end();
});

test("the passcode-free case is documented as open", function (t) {
  t.match(
    read("readme.md"),
    /with no passcode the gate is open/i,
    "the readme explains what an empty passcode means"
  );
  t.match(
    read(".env.example"),
    /the gate is OPEN to anyone/i,
    ".env.example warns next to the setting"
  );
  t.match(
    read("lib/app.js"),
    /no passcode is configured/,
    "the server logs a startup notice for an open instance"
  );
  t.end();
});
