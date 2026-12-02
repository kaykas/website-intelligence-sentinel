import fs from 'node:fs';
import path from 'node:path';

const MAX_SYMLINK_HOPS = 40;
// O_NOFOLLOW is unavailable on Windows; fall back to the lstat pre-check there.
const O_NOFOLLOW: number = fs.constants.O_NOFOLLOW ?? 0;

function lstatOrNull(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

/**
 * Resolves the canonical on-disk location of a path that may not exist yet.
 * Existing ancestors are canonicalized with realpath, and dangling symbolic
 * links are followed by hand so a link that points at a missing file outside
 * a root can never pass a containment check.
 */
export function resolveRealPath(targetPath: string, hops = 0): string {
  const resolved = path.resolve(targetPath);
  const trailing: string[] = [];
  let current = resolved;

  for (;;) {
    const stat = lstatOrNull(current);
    if (stat) {
      let real: string;
      try {
        real = fs.realpathSync(current);
      } catch {
        if (!stat.isSymbolicLink() || hops >= MAX_SYMLINK_HOPS) {
          return resolved;
        }
        // Dangling (or looping) symlink: follow its literal target manually
        let linkTarget: string;
        let realParent: string;
        try {
          linkTarget = fs.readlinkSync(current);
          realParent = fs.realpathSync(path.dirname(current));
        } catch {
          return resolved;
        }
        real = resolveRealPath(path.resolve(realParent, linkTarget), hops + 1);
      }
      return trailing.length > 0 ? path.join(real, ...trailing) : real;
    }

    const parent = path.dirname(current);
    if (parent === current) return resolved;
    trailing.unshift(path.basename(current));
    current = parent;
  }
}

export function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, candidatePath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }

  // Also check canonical realpath containment when root exists on disk
  if (fs.existsSync(resolvedRoot)) {
    const realRoot = resolveRealPath(resolvedRoot);
    const realTarget = resolveRealPath(resolvedTarget);
    const realRel = path.relative(realRoot, realTarget);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return false;
    }
  }

  return true;
}

export interface SafeWriteOptions {
  /** When set, the write target must resolve (through symlinks) inside this directory. */
  rootDir?: string;
  /** Append instead of truncating. */
  append?: boolean;
  /**
   * With `rootDir`: a symlinked target whose real location is still inside the
   * root is written at that real location (for example `CLAUDE.md -> AGENTS.md`).
   * Links that leave the root are always refused.
   */
  followSymlinksInsideRoot?: boolean;
}

function describeTarget(resolved: string, rootDir?: string): string {
  if (rootDir) {
    const rel = path.relative(path.resolve(rootDir), resolved);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  }
  return path.basename(resolved);
}

/**
 * Validates a file write target without touching it. Throws when the target
 * is a symbolic link (live or dangling), is not a regular file, or resolves
 * outside `rootDir` when a root is supplied.
 */
export function assertSafeWriteTarget(destPath: string, options: SafeWriteOptions = {}): string {
  const resolved = path.resolve(destPath);
  const label = describeTarget(resolved, options.rootDir);

  const stat = lstatOrNull(resolved);
  if (stat?.isSymbolicLink()) {
    if (options.rootDir && options.followSymlinksInsideRoot) {
      const realRoot = resolveRealPath(options.rootDir);
      const realTarget = resolveRealPath(resolved);
      const rel = path.relative(realRoot, realTarget);
      const realStat = lstatOrNull(realTarget);
      if (
        rel &&
        !rel.startsWith('..') &&
        !path.isAbsolute(rel) &&
        !realStat?.isSymbolicLink() &&
        (!realStat || realStat.isFile())
      ) {
        return realTarget;
      }
    }
    throw new Error(`Refusing to write through symbolic link: ${label}`);
  }
  if (stat && !stat.isFile()) {
    throw new Error(`Refusing to overwrite a path that is not a regular file: ${label}`);
  }
  if (options.rootDir && !isPathInsideRoot(options.rootDir, resolved)) {
    throw new Error(`Write target must resolve inside the project root directory: ${label}`);
  }
  return resolved;
}

/**
 * Writes UTF-8 text without following a symbolic link at the destination.
 * Parent directories are created after the containment check passes.
 */
export function writeTextFileSafe(
  destPath: string,
  content: string,
  options: SafeWriteOptions = {}
): string {
  const resolved = assertSafeWriteTarget(destPath, options);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });

  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    (options.append ? fs.constants.O_APPEND : fs.constants.O_TRUNC) |
    O_NOFOLLOW;

  let fd: number;
  try {
    fd = fs.openSync(resolved, flags, 0o644);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
      throw new Error(
        `Refusing to write through symbolic link: ${describeTarget(resolved, options.rootDir)}`
      );
    }
    throw err;
  }
  try {
    fs.writeFileSync(fd, content, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  return resolved;
}
