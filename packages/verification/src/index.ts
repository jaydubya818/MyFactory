import { spawn, execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_VERIFICATION_IMAGE = "node:22-bookworm";
/** Fixed browser profile for explicitly host-pinned productive images; below all existing maximums. */
export const PINNED_BROWSER_VERIFICATION_LIMITS = Object.freeze({ cpus: 1, memoryMb: 1024, pids: 192, timeoutMs: 120_000 });

export interface VerificationLimits {
  timeoutMs?: number;
  cpus?: number;
  memoryMb?: number;
  pids?: number;
  maxLogBytes?: number;
}

export interface VerificationInput {
  resourceKey?: string;
  repositoryPath: string;
  candidateSha: string;
  commands: string[];
  artifactDir: string;
  image?: string;
  limits?: VerificationLimits;
  /** "browser" runs the same network-less, read-only-image container with a writable
   * disposable copy of the exact export, a larger memory/shm budget and no host mounts
   * beyond the read-only export. Default "standard" is unchanged. */
  profile?: "standard" | "browser";
  signal?: AbortSignal;
}

export interface VerificationCheck {
  candidateCommit: string;
  candidateTree: string | null;
  command: string;
  status: "passed" | "failed" | "unavailable";
  exitCode: number | null;
  startedAt: string;
  finishedAt: string;
  logPath: string;
  reason: string | null;
}

export interface VerificationResult {
  candidateCommit: string;
  candidateTree: string | null;
  image: string;
  checks: VerificationCheck[];
  manifestPath: string;
  exportStatus: "ready" | "unavailable";
  reason: string | null;
}

interface RequiredLimits {
  timeoutMs: number;
  cpus: number;
  memoryMb: number;
  pids: number;
  maxLogBytes: number;
}

interface TreeEntry {
  mode: string;
  objectId: string;
  path: string;
}

/** Tool caches (for example Vite's `.vite-temp`) are written next to the nearest node_modules. The image's own
 * /node_modules is read-only, so give the disposable copy a writable node_modules directory whose entries link to
 * the image's installed packages. Nothing is installed and no network is used. */
const BROWSER_NODE_MODULES_PRELUDE = 'if [ -d /node_modules ] && [ ! -e /work/node_modules ]; then mkdir /work/node_modules && for e in /node_modules/* /node_modules/.[!.]*; do [ -e "$e" ] && ln -s "$e" "/work/node_modules/${e##*/}"; done; fi';
/** After a failed browser check, print the page snapshot Playwright wrote for each failed test (the yaml block of error-context.md, otherwise lost with the
 * disposable container) between host markers, bounded, and keep the command's exit status. Output only: no new authority, network or write. */
export const BROWSER_PAGE_CONTEXT_EPILOGUE = `; rc=$?; if [ "$rc" -ne 0 ]; then n=0; for f in test-results/*/error-context.md; do [ -f "$f" ] || continue; ` +
  `n=$((n+1)); [ "$n" -gt 6 ] && break; printf '\\n[page-context %s]\\n' "$f"; sed -n '/^\`\`\`yaml/,/^\`\`\`$/p' "$f" | head -c 4000; ` +
  `printf '\\n[/page-context]\\n'; done; fi; exit "$rc"`;
export const BROWSER_PROFILE_LIMITS: VerificationLimits = {
  timeoutMs: 300_000, cpus: 2, memoryMb: 2_048, pids: 256, maxLogBytes: 4_000_000,
};
const DEFAULT_LIMITS: RequiredLimits = {
  timeoutMs: 120_000,
  cpus: 1,
  memoryMb: 512,
  pids: 64,
  maxLogBytes: 2_000_000,
};

function limitsFor(input: VerificationLimits | undefined): RequiredLimits {
  const limits = { ...DEFAULT_LIMITS, ...input };
  const maximums = {
    timeoutMs: 600_000,
    memoryMb: 4_096,
    pids: 256,
    maxLogBytes: 10_000_000,
  };
  for (const key of ["timeoutMs", "memoryMb", "pids", "maxLogBytes"] as const) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0 || limits[key] > maximums[key]) {
      throw new RangeError(`${key} must be between 1 and ${maximums[key]}`);
    }
  }
  if (!Number.isFinite(limits.cpus) || limits.cpus <= 0 || limits.cpus > 4) {
    throw new RangeError("cpus must be greater than 0 and no more than 4");
  }
  return limits;
}

async function runTool(
  binary: string,
  args: string[],
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<Buffer> {
  const { stdout } = await execFileAsync(binary, args, {
    encoding: "buffer",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    signal,
  });
  return stdout as Buffer;
}

function parseTree(buffer: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let start = 0;
  while (start < buffer.length) {
    const end = buffer.indexOf(0, start);
    if (end < 0) throw new Error("Git tree output was not NUL terminated");
    const entry = buffer.subarray(start, end);
    const tab = entry.indexOf(9);
    if (tab < 0) throw new Error("Git tree entry was malformed");
    const [mode, type, objectId] = entry.subarray(0, tab).toString("ascii").split(" ");
    const path = decoder.decode(entry.subarray(tab + 1));
    if (type !== "blob" || !["100644", "100755", "120000"].includes(mode)) {
      throw new Error(`Unsupported Git tree entry: ${path}`);
    }
    if (
      path.length === 0 || path.startsWith("/") || path !== posix.normalize(path) ||
      path.split("/").some((part) => part === ".." || part === "." || part === ".git")
    ) {
      throw new Error(`Unsafe Git tree path: ${path}`);
    }
    entries.push({ mode, objectId, path });
    start = end + 1;
  }
  return entries;
}

async function blobId(
  path: string,
  algorithm: "sha1" | "sha256",
  symlink: boolean,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new Error("Verification cancelled");
  const size = symlink ? readlinkSync(path, { encoding: "buffer" }).length : statSync(path).size;
  const hash = createHash(algorithm).update(`blob ${size}\0`);
  if (symlink) {
    hash.update(readlinkSync(path, { encoding: "buffer" }));
  } else {
    for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  }
  return hash.digest("hex");
}

async function assertExactExport(
  exportDir: string,
  entries: TreeEntry[],
  algorithm: "sha1" | "sha256",
  signal?: AbortSignal,
): Promise<void> {
  const expected = new Set(entries.map((entry) => entry.path));
  for (const entry of entries) {
    if (signal?.aborted) throw new Error("Verification cancelled");
    const file = join(exportDir, entry.path);
    let details;
    try {
      details = lstatSync(file);
    } catch {
      throw new Error(`Git archive omitted committed file: ${entry.path}`);
    }
    const symlink = entry.mode === "120000";
    if (symlink !== details.isSymbolicLink() || (!symlink && !details.isFile())) {
      throw new Error(`Git archive changed file type: ${entry.path}`);
    }
    if (!symlink && details.isFile() && Boolean(details.mode & 0o111) !== (entry.mode === "100755")) {
      throw new Error(`Git archive changed executable mode: ${entry.path}`);
    }
    if (await blobId(file, algorithm, symlink, signal) !== entry.objectId) {
      throw new Error(`Git archive changed committed content: ${entry.path}`);
    }
  }

  function walk(directory: string, prefix: string): void {
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      const fullPath = join(directory, item.name);
      if (item.isDirectory()) walk(fullPath, relative);
      else if (!expected.has(relative)) throw new Error(`Git archive added untracked content: ${relative}`);
    }
  }
  walk(exportDir, "");
}

interface DockerOutcome {
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
  launchError: string | null;
  cleanupError: string | null;
}

async function runDocker(
  args: string[],
  containerName: string,
  limits: RequiredLimits,
  signal?: AbortSignal,
): Promise<DockerOutcome> {
  if (signal?.aborted) {
    return {
      exitCode: null, output: "", timedOut: false, aborted: true,
      launchError: null, cleanupError: null,
    };
  }
  const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
  const chunks: Buffer[] = [];
  let capturedBytes = 0;
  let truncated = false;
  let tail = "";
  let timedOut = false;
  let aborted = false;
  let launchError: string | null = null;
  let cleanupError: string | null = null;
  const capture = (data: Buffer): void => {
    tail = (tail + data.toString("utf8")).slice(-4096);
    const available = limits.maxLogBytes - capturedBytes;
    if (available > 0) {
      const part = data.subarray(0, available);
      chunks.push(part);
      capturedBytes += part.length;
    }
    if (data.length > available) truncated = true;
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  const killGroup = (): void => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const onAbort = (): void => {
    aborted = true;
    killGroup();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup();
  }, limits.timeoutMs);
  const exitCode = await new Promise<number | null>((resolveExit) => {
    child.once("error", (error) => {
      launchError = error.message;
      resolveExit(null);
    });
    child.once("close", (code) => resolveExit(code));
  });
  clearTimeout(timer);
  signal?.removeEventListener("abort", onAbort);
  if (timedOut || aborted) {
    try {
      await runTool("docker", ["rm", "-f", containerName], 5_000);
    } catch (error) {
      cleanupError = error instanceof Error ? error.message : String(error);
    }
  }
  const output = Buffer.concat(chunks).toString("utf8") +
    (truncated ? "\n[verification log truncated]\n" : "");
  return {
    exitCode,
    output: output + (truncated ? `\n[tail]\n${tail}` : ""),
    timedOut,
    aborted,
    launchError,
    cleanupError,
  };
}

function unavailableCheck(
  result: VerificationResult,
  command: string,
  index: number,
  directory: string,
  reason: string,
): VerificationCheck {
  const timestamp = new Date().toISOString();
  const logPath = join(directory, `check-${String(index + 1).padStart(3, "0")}.log`);
  writeFileSync(logPath, `${reason}\n`, { mode: 0o600 });
  return {
    candidateCommit: result.candidateCommit,
    candidateTree: result.candidateTree,
    command,
    status: "unavailable",
    exitCode: null,
    startedAt: timestamp,
    finishedAt: timestamp,
    logPath,
    reason,
  };
}

async function verifyWhitespace(
  repositoryPath: string,
  result: VerificationResult,
  command: string,
  index: number,
  directory: string,
  signal?: AbortSignal,
): Promise<VerificationCheck> {
  const startedAt = new Date().toISOString();
  let status: VerificationCheck["status"] = "passed";
  let exitCode: number | null = 0;
  let reason: string | null = null;
  let output = "No whitespace errors found.\n";

  try {
    await runTool("git", [
      "-C", repositoryPath, "diff-tree", "--root", "--check", "--no-commit-id", "-r", result.candidateCommit,
    ], 30_000, signal);
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { stdout?: Buffer | string; stderr?: Buffer | string };
    const stdout = Buffer.isBuffer(details.stdout) ? details.stdout.toString("utf8") : details.stdout ?? "";
    const stderr = Buffer.isBuffer(details.stderr) ? details.stderr.toString("utf8") : details.stderr ?? "";
    output = `${stdout}${stderr}` || `${details.message}\n`;
    exitCode = typeof details.code === "number" ? details.code : null;
    if (signal?.aborted || exitCode === null) {
      status = "unavailable";
      reason = signal?.aborted ? "Whitespace check cancelled" : `Git unavailable: ${details.message}`;
    } else {
      status = "failed";
    }
  }

  const finishedAt = new Date().toISOString();
  const logPath = join(directory, `check-${String(index + 1).padStart(3, "0")}.log`);
  writeFileSync(logPath, output, { mode: 0o600 });
  return {
    candidateCommit: result.candidateCommit,
    candidateTree: result.candidateTree,
    command,
    status,
    exitCode,
    startedAt,
    finishedAt,
    logPath,
    reason,
  };
}

function persistManifest(result: VerificationResult): void {
  writeFileSync(result.manifestPath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
}

export async function verifyCandidate(input: VerificationInput): Promise<VerificationResult> {
  return verifySource(input, false);
}
/** Pre-completion check of an immutable scoped tree; never a candidate receipt. */
export async function verifyWorkspaceTree(input: Omit<VerificationInput,'candidateSha'> & {tree:string}): Promise<VerificationResult> {
  return verifySource({...input,candidateSha:input.tree}, true);
}
/** Host-leased source (LOCAL_V4): owned read-only bytes produced by the producer, never the worker's repository. */
export interface LeasedSourceInput {
  sourceInput?: { schema: string; runId: string; workOrderId: string; kind: string; commit: string | null; tree: string; files: Readonly<Record<string, string>> };
  sourceArtifact?: { schema: string; path: string; tree: string; manifestSha256: string };
}
type Lease = { tree: string; commit: string | null; path: string };
function leaseFor(input: VerificationInput & LeasedSourceInput, treeOnly: boolean): Lease {
  const source = input.sourceInput, artifact = input.sourceArtifact;
  // No silent fallback to the repository: a leased verifier without a complete, matching lease refuses.
  if (!source || !artifact || source.schema !== "local-v4-fixture-source/v1" || artifact.schema !== "local-v4-source-artifact/v1" ||
    source.tree !== artifact.tree || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(source.tree) || !isAbsolute(artifact.path) ||
    artifact.path.includes(",") || input.commands.includes("git diff --check")) throw new TypeError("A complete leased source is required");
  const wanted = input.candidateSha.toLowerCase();
  if (treeOnly ? source.commit !== null || source.tree !== wanted : source.commit !== wanted) throw new TypeError("Leased source does not match the requested candidate");
  const real = realpathSync(artifact.path), stat = lstatSync(real);
  if (real !== artifact.path || !stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o222) !== 0 || stat.uid !== process.getuid!()) throw new TypeError("Leased source directory is not an owned read-only directory");
  // Byte-exact comparison of the whole directory against the leased files before anything runs on it.
  const seen = new Set<string>();
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, absolute = join(dir, entry.name), entryStat = lstatSync(absolute);
      if (entryStat.isSymbolicLink() || entryStat.uid !== process.getuid!() || (entryStat.mode & 0o222) !== 0) throw new TypeError("Leased source entry is not an owned read-only entry");
      if (entryStat.isDirectory()) walk(absolute, path);
      else if (entryStat.isFile() && entryStat.nlink === 1) {
        if (!Object.hasOwn(source.files, path) || !readFileSync(absolute).equals(Buffer.from(source.files[path]))) throw new TypeError("Leased source bytes differ");
        seen.add(path);
      } else throw new TypeError("Leased source contains an unsupported entry");
    }
  };
  walk(real, "");
  if (seen.size !== Object.keys(source.files).length) throw new TypeError("Leased source file set differs");
  return { tree: source.tree, commit: source.commit, path: real };
}
/** Real Docker verification of the host-leased source artifact (mounted read-only into the existing no-network container). */
export async function verifyLeasedCandidate(input: VerificationInput & LeasedSourceInput): Promise<VerificationResult> {
  return verifySource(input, false, leaseFor(input, false));
}
export async function verifyLeasedTree(input: Omit<VerificationInput, "candidateSha"> & LeasedSourceInput & { tree: string }): Promise<VerificationResult> {
  const full = { ...input, candidateSha: input.tree };
  return verifySource(full, true, leaseFor(full, true));
}
async function verifySource(input: VerificationInput, treeOnly: boolean, lease?: Lease): Promise<VerificationResult> {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(input.candidateSha)) {
    throw new TypeError("candidateSha must be a full Git commit SHA");
  }
  if (input.commands.length === 0 || input.commands.some((command) => !command.trim())) {
    throw new TypeError("commands must contain at least one nonempty command");
  }
  if (input.profile !== undefined && input.profile !== "standard" && input.profile !== "browser") {
    throw new TypeError("profile must be standard or browser");
  }
  const browser = input.profile === "browser";
  const limits = limitsFor({ ...(browser ? BROWSER_PROFILE_LIMITS : {}), ...input.limits });
  const image = input.image ?? DEFAULT_VERIFICATION_IMAGE;
  if (!/^[A-Za-z0-9][A-Za-z0-9_./:@-]*$/.test(image)) {
    throw new TypeError("image must be a local Docker image reference without whitespace or options");
  }
  let repositoryPathForContainment: string;
  try {
    repositoryPathForContainment = realpathSync(input.repositoryPath);
  } catch {
    repositoryPathForContainment = resolve(input.repositoryPath);
  }
  const requestedArtifactRelative = relative(repositoryPathForContainment, resolve(input.artifactDir));
  if (!requestedArtifactRelative.startsWith("..") && !isAbsolute(requestedArtifactRelative)) {
    throw new Error("artifactDir must be outside the target repository");
  }
  mkdirSync(input.artifactDir, { recursive: true });
  const artifactRoot = realpathSync(input.artifactDir);
  const artifactRelativeToRepository = relative(repositoryPathForContainment, artifactRoot);
  if (!artifactRelativeToRepository.startsWith("..") && !isAbsolute(artifactRelativeToRepository)) {
    throw new Error("artifactDir must be outside the target repository");
  }
  const evidenceDir = realpathSync(mkdtempSync(join(resolve(input.artifactDir), "verification-")));
  const temporaryDir = mkdtempSync(join(evidenceDir, ".candidate-"));
  const exportDir = lease ? lease.path : join(temporaryDir, "export");
  const archivePath = join(temporaryDir, "candidate.tar");
  if (!lease) {
    mkdirSync(exportDir, { mode: 0o755 });
    chmodSync(exportDir, 0o755);
  }
  const result: VerificationResult = {
    candidateCommit: input.candidateSha.toLowerCase(),
    candidateTree: null,
    image,
    checks: [],
    manifestPath: join(evidenceDir, "manifest.json"),
    exportStatus: "unavailable",
    reason: null,
  };
  persistManifest(result);

  try {
    try {
      if (lease) {
        result.candidateTree = lease.tree;
        if (input.signal?.aborted) throw new Error("Verification cancelled");
        result.exportStatus = "ready";
        persistManifest(result);
      } else {
      const repositoryPath = realpathSync(input.repositoryPath);
      const resolved = (await runTool("git", ["-C", repositoryPath, "rev-parse", "--verify", `${result.candidateCommit}^{${treeOnly ? "tree" : "commit"}}`], 30_000, input.signal))
        .toString("utf8").trim();
      if (resolved !== result.candidateCommit) throw new Error("Candidate did not resolve to the requested commit");
      result.candidateTree = (await runTool("git", ["-C", repositoryPath, "rev-parse", `${resolved}^{tree}`], 30_000, input.signal))
        .toString("utf8").trim();
      const format = (await runTool("git", ["-C", repositoryPath, "rev-parse", "--show-object-format"], 30_000, input.signal))
        .toString("utf8").trim();
      if (format !== "sha1" && format !== "sha256") throw new Error(`Unsupported Git object format: ${format}`);
      const entries = parseTree(await runTool("git", ["-C", repositoryPath, "ls-tree", "-r", "-z", "--full-tree", resolved], 30_000, input.signal));
      await runTool("git", ["-C", repositoryPath, "archive", "--format=tar", `--output=${archivePath}`, resolved], 30_000, input.signal);
      await runTool("tar", ["-xf", archivePath, "-C", exportDir], 30_000, input.signal);
      if (input.signal?.aborted) throw new Error("Verification cancelled");
      await assertExactExport(exportDir, entries, format, input.signal);
      if (input.signal?.aborted) throw new Error("Verification cancelled");
      if (existsSync(join(exportDir, ".git"))) throw new Error("Export unexpectedly contains .git metadata");
      if (exportDir.includes(",")) throw new Error("Export path contains a comma unsupported by Docker --mount");
      result.exportStatus = "ready";
      persistManifest(result);
      }
    } catch (error) {
      result.reason = `Candidate export unavailable: ${error instanceof Error ? error.message : String(error)}`;
      input.commands.forEach((command, index) => {
        result.checks.push(unavailableCheck(result, command, index, evidenceDir, result.reason!));
      });
      persistManifest(result);
      return result;
    }

    let infrastructureFailure: string | null = null;
    for (const [index, command] of input.commands.entries()) {
      if (input.signal?.aborted) infrastructureFailure = "Verification cancelled";
      if (infrastructureFailure) {
        result.checks.push(unavailableCheck(result, command, index, evidenceDir, infrastructureFailure));
        persistManifest(result);
        continue;
      }
      if (command === "git diff --check") {
        const repositoryPath = realpathSync(input.repositoryPath);
        const check = await verifyWhitespace(
          repositoryPath, result, command, index, evidenceDir, input.signal,
        );
        result.checks.push(check);
        if (check.status === "unavailable") infrastructureFailure = check.reason;
        persistManifest(result);
        continue;
      }
      const startedAt = new Date().toISOString();
      const name = `factory-verify-${randomUUID()}`;
      const args = [
        "run", "--rm", "--pull=never", "--name", name,
        ...(input.resourceKey ? ["--label", `factory.run=${input.resourceKey}`] : []),
        "--network=none", "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges", "--user=65534:65534",
        `--pids-limit=${limits.pids}`, `--cpus=${limits.cpus}`,
        `--memory=${limits.memoryMb}m`, `--memory-swap=${limits.memoryMb}m`,
        ...(browser ? ["--shm-size=512m"] : []),
        "--mount", `type=bind,source=${exportDir},target=/src,readonly`,
        "--tmpfs", `/tmp:rw,nosuid,nodev,size=${browser ? 512 : 64}m`,
        ...(browser ? ["--tmpfs", "/work:rw,nosuid,nodev,size=512m,uid=65534,gid=65534,mode=0755"] : []),
        `--workdir=${browser ? "/work" : "/src"}`, "--env=HOME=/tmp", "--entrypoint=/bin/sh",
        // Browser tests need writable output directories: run an isolated copy of the exact export, never the mount.
        image, "-lc", browser ? `cp -R /src/. /work/ && ${BROWSER_NODE_MODULES_PRELUDE} && ${command}${BROWSER_PAGE_CONTEXT_EPILOGUE}` : command,
      ];
      const outcome = await runDocker(args, name, limits, input.signal);
      const finishedAt = new Date().toISOString();
      const logPath = join(evidenceDir, `check-${String(index + 1).padStart(3, "0")}.log`);
      writeFileSync(logPath, outcome.output, { mode: 0o600 });
      let status: VerificationCheck["status"] = outcome.exitCode === 0 ? "passed" : "failed";
      let reason: string | null = null;
      if (outcome.aborted) {
        status = "unavailable";
        reason = `Verification cancelled${outcome.cleanupError ? `; container removal failed: ${outcome.cleanupError}` : ""}`;
        infrastructureFailure = reason;
      } else if (outcome.launchError || outcome.exitCode === 125 ||
        /permission denied while trying to connect to (?:the )?docker|cannot connect to the docker daemon|failed to connect to docker|docker daemon is not running/i.test(outcome.output)) {
        status = "unavailable";
        reason = `Docker unavailable: ${outcome.launchError ?? outcome.output.trim()}`;
        infrastructureFailure = reason;
      } else if (outcome.timedOut) {
        status = "unavailable";
        reason = `Check exceeded ${limits.timeoutMs} ms; container removal ${outcome.cleanupError ? `failed: ${outcome.cleanupError}` : "attempted"}`;
      } else if (outcome.exitCode === 137) {
        status = "unavailable";
        reason = "Check was killed at the configured resource limit";
      } else if (outcome.exitCode === null || outcome.exitCode === 143) {
        // The Docker client died or was signalled without an exit status: the container's outcome is unknown.
        status = "unavailable";
        reason = "Docker client terminated without a reliable exit status; outcome is unknown";
      } else if (outcome.exitCode === 126 || outcome.exitCode === 127) {
        status = "unavailable";
        reason = "Required executable is unavailable in the verification image";
      } else if (/read-only file system|\bEROFS\b|(?:EACCES|permission denied).{0,120}\/src/i.test(outcome.output)) {
        status = "unavailable";
        reason = "Check requires writes to the read-only candidate or container filesystem";
      }
      result.checks.push({
        candidateCommit: result.candidateCommit,
        candidateTree: result.candidateTree,
        command,
        status,
        exitCode: outcome.exitCode,
        startedAt,
        finishedAt,
        logPath,
        reason,
      });
      persistManifest(result);
    }
    return result;
  } finally {
    rmSync(temporaryDir, { recursive: true, force: true });
  }
}
