// Port forwards from this computer to remote spaces: each space's saved list (`8080,3000:4000`,
// local or local:remote ports) runs as one hidden hc terminal with `keepup ssh -N -L ...` to the
// space's machine. This module parses and validates the lists, builds the hc command, and decides
// which forward terminals to start or kill and which lists to forget. It imports nothing, so it runs
// under bun.
// The same file lives in `port-forward`: a mod cannot import from another mod's folder.

/** Shared-state key of the saved lists: `{ [spaceId]: "8080,3000:4000" }`. */
export const FORWARDS_KEY = "space.forwards";

/** Label naming the space a forward terminal serves. */
export const FORWARD_LABEL = "ap.fwd.space";

/** Label holding the normalized list a forward terminal was started with. */
export const SPEC_LABEL = "ap.fwd.spec";

/**
 * Parses a comma-separated port list into `{ spec, forwards }`, where `spec` is the normalized list
 * and `forwards` its `{ local, remote }` pairs, or into `{ error }` with a message for the person.
 */
export function parseSpec(text) {
  const forwards = [];

  for (const entry of text.replace(/\s+/g, "").split(",").filter(Boolean)) {
    const m = entry.match(/^(\d+)(?::(\d+))?$/);
    if (!m) return { error: `"${entry}" is not a port or local:remote pair` };

    const local = Number(m[1]);
    const remote = Number(m[2] ?? m[1]);
    const bad = [local, remote].find((p) => p < 1 || p > 65535);
    if (bad !== undefined) return { error: `port ${bad} is out of range (1-65535)` };
    if (forwards.some((f) => f.local === local)) return { error: `local port ${local} is listed twice` };

    forwards.push({ local, remote });
  }

  return { spec: forwards.map(formatForward).join(","), forwards };
}

/**
 * Parses a space's new list and checks that none of its local ports is already forwarded by
 * another space's saved list. `nameOf(spaceId)` names that other space in the message.
 */
export function validateSpec(text, spaceId, saved, nameOf) {
  const parsed = parseSpec(text);
  if (parsed.error) return parsed;

  for (const [other, spec] of Object.entries(saved ?? {})) {
    if (other === spaceId) continue;

    const taken = new Set(parseSpec(spec).forwards?.map((f) => f.local));
    const clash = parsed.forwards.find((f) => taken.has(f.local));
    if (clash) return { error: `local port ${clash.local} is already forwarded by ${nameOf(other)}` };
  }

  return parsed;
}

/** The forward terminal's hc name: unique among live terminals, so a space can't get two. */
export function forwardName(spaceId) {
  // FNV-1a: a short stable id within hc's `1-32 of a-z 0-9 - _` names.
  let hash = 0x811c9dc5;
  for (let i = 0; i < spaceId.length; i++) {
    hash ^= spaceId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `fwd-${hash.toString(16).padStart(8, "0")}`;
}

/**
 * The `hc` arguments starting a planned forward (`{ space, spec, target }`); `home` is this computer's.
 * The terminal goes away when it ends (`--rm`): keepup only ends when killed.
 */
export function forwardCommand(home, { space, spec, target }) {
  const tunnels = parseSpec(spec).forwards.flatMap((f) => ["-L", `127.0.0.1:${f.local}:localhost:${f.remote}`]);

  return [
    "run", "--bg", "--json", "--no-parent", "--rm",
    "--name", forwardName(space),
    "--label", `${FORWARD_LABEL}=${space}`,
    "--label", `${SPEC_LABEL}=${spec}`,
    "--",
    `${home}/.local/utils/keepup`, "ssh", "-N",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=5",
    "-o", "ServerAliveCountMax=3",
    "-o", "BatchMode=yes",
    // hc terminals inherit macOS's empty launchd agent, not 1Password's.
    "-o", "IdentityAgent=~/.ssh/ssh_auth_sock",
    "-o", "IdentitiesOnly=yes",
    ...tunnels,
    target,
  ];
}

/**
 * Decides what brings the forward terminals in line with the saved lists:
 * `{ start: [{ space, spec, target }], kill: [address], forget: [spaceId] }`. Ended terminals don't
 * count. A space whose machine isn't loaded is left alone, so an unreachable machine never loses its
 * forwards. Nothing happens until a list was ever saved.
 *
 * Inputs: `saved` lists, `spaces()`, `machines()` as `layouts`, `hc machine ls` entries as
 * `machines`, and `terminals()`.
 */
export function planForwards({ saved, spaces, layouts, machines, terminals }) {
  const plan = { start: [], kill: [], forget: [] };
  if (!saved) return plan;

  const ids = new Set(spaces.map((s) => s.id));
  const gone = (id) => !ids.has(id) && layouts.some((l) => l.name === machineOf(id) && l.layout === "ready");
  const running = new Set();

  for (const t of terminals) {
    const space = t.labels?.[FORWARD_LABEL];
    if (!space || t.state !== "live") continue;

    if (running.has(space) || saved[space] !== t.labels[SPEC_LABEL] || gone(space)) plan.kill.push(t.address);
    running.add(space); // a dying forward still holds its name: a later pass starts the new one
  }

  for (const [space, spec] of Object.entries(saved)) {
    if (gone(space)) {
      plan.forget.push(space);
      continue;
    }

    const machine = machines.find((m) => m.name === spaces.find((s) => s.id === space)?.machine);
    if (running.has(space) || !spec || !machine?.target || machine.via || machine.temporary) continue;

    plan.start.push({ space, spec, target: machine.target });
  }

  return plan;
}

/** Tooltip of a space's forwards: the target, then each `local → remote` with whether it listens. */
export function forwardTip(spec, upPorts, target) {
  const lines = parseSpec(spec).forwards.map((f) => `${f.local} → ${f.remote} ${upPorts.has(f.local) ? "up" : "down"}`);
  return [`Forwards to ${target}`, ...lines].join("\n");
}

function formatForward({ local, remote }) {
  return local === remote ? `${local}` : `${local}:${remote}`;
}

// Remote space ids carry their machine as a `machine/` prefix.
function machineOf(spaceId) {
  const slash = spaceId.indexOf("/");
  return slash < 0 ? null : spaceId.slice(0, slash);
}
