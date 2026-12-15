# Run burgee so the agent cannot change it

By default your editor starts burgee, and burgee starts the agent, all as you: one operating-system user. That user can write burgee's settings file and its program files, so an agent that gets a command past the gate (or runs one without asking) can change burgee too. burgee's self-check notices that before its next decision and refuses every action from then on, but it cannot stop the change, and it cannot see a change made before it started.

The fix is a privilege boundary: give burgee's files to another user, so the agent's user can read them but not write them. Then burgee **detects changes to itself and fails closed, and is tamper-resistant when run as a separate user**. Without that boundary it only detects and fails closed.

Two setups, from simple to stronger. Both are Linux and macOS; adjust paths to taste.

## 1. Another user owns burgee's files (simple)

burgee and the agent still run as you. Root owns burgee's program and settings, so neither you nor the agent can edit them without `sudo`.

```sh
# Install burgee's program somewhere root owns. From a release tarball (docs/VERIFY.md shows how to check it first):
sudo mkdir -p /opt/burgee
sudo npm install --prefix /opt/burgee ./johndfowler-burgee-core-X.Y.Z.tgz ./johndfowler-burgee-X.Y.Z.tgz
# Or from a clone: pnpm build, then pnpm --filter @johndfowler/burgee-core --filter @johndfowler/burgee pack, and install those two.

# Settings, also owned by root and not writable by anyone else.
sudo mkdir -p /etc/burgee
sudo cp burgee.json /etc/burgee/burgee.json
sudo chown -R root:root /opt/burgee /etc/burgee      # macOS: root:wheel
sudo chmod -R go-w /opt/burgee /etc/burgee

# Your editor's agent command (mkdir -p ~/.burgee once, for the ledger):
/opt/burgee/node_modules/.bin/burgee --config /etc/burgee/burgee.json --ledger ~/.burgee/decisions.jsonl -- fx acp --ask
```

What you get: the agent's user gets `EACCES` (permission denied) when it tries to write burgee's program or settings. A test does exactly this on every CI run ([`packages/proxy/test/self-check.test.ts`](https://github.com/johndfowler/burgee/blob/main/packages/proxy/test/self-check.test.ts), "separate operating-system user"): root owns a copy of the built gate and its settings, a stand-in agent tries to append to both, both writes fail with `EACCES`, and burgee keeps gating normally.

What you do not get: burgee still runs as you, so the agent's user can still send it signals (stop it), and it can read the decision ledger's private key, which sits in your home folder. Stopping burgee ends the agent's connection, so that fails closed, but a key the agent can read means the ledger can be rewritten (it stays tamper-evident only against a head hash kept elsewhere). Setup 2 closes both.

## 2. burgee runs as its own user (stronger)

burgee runs as a user of its own (here `burgee`), which owns its settings, ledger, and key. It starts the agent as you through `sudo`, so the agent cannot write burgee's files, read its key, or signal its process.

```sh
# A system user with no login shell, and folders only it can write.
sudo useradd --system --shell /usr/sbin/nologin burgee            # macOS: create a hidden user with dscl or System Settings
sudo mkdir -p /etc/burgee /var/lib/burgee
sudo cp burgee.json /etc/burgee/burgee.json
sudo chown -R root:root /etc/burgee && sudo chmod -R go-w /etc/burgee
sudo chown burgee /var/lib/burgee && sudo chmod 700 /var/lib/burgee
```

Two `sudo` rules (`sudo visudo -f /etc/sudoers.d/burgee`), with `dev` as your user name: you may start burgee as `burgee`, and `burgee` may start fx as you. Nothing else.

```text
dev    ALL=(burgee) NOPASSWD: /opt/burgee/node_modules/.bin/burgee
burgee ALL=(dev)    NOPASSWD: /usr/local/bin/fx
```

Your editor's agent command:

```sh
sudo -n -u burgee /opt/burgee/node_modules/.bin/burgee --config /etc/burgee/burgee.json \
  --ledger /var/lib/burgee/decisions.jsonl -- sudo -n -u dev /usr/local/bin/fx acp --ask
```

Notes: `sudo` starts each program with a clean environment, so pass what fx needs (its key, `HOME`) with `--preserve-env=NAME` or fx's own settings file. The workspace must be readable by `burgee` only for files burgee itself reads (its settings), not for the agent's work. This setup is documented, not tested in CI: it needs `sudoers` changes a CI runner should not make.

## Optional: make the files immutable

An immutable file cannot be changed or deleted, even by its owner, until the flag is removed (which needs root on Linux, and root or the owner on macOS):

```sh
sudo chattr +i /etc/burgee/burgee.json         # Linux (ext4, xfs, btrfs); undo with chattr -i
sudo chflags schg /etc/burgee/burgee.json      # macOS, system flag (root to undo); chflags uchg is the user flag
```

On Linux, CI checks that `chattr +i` stops a write even by the file's owner, where the runner's file system supports it. The macOS flag is documented, not tested in CI. Remember the flag before you upgrade burgee: an install fails on an immutable file.

## Keep the ledger's head off the machine

The decision ledger is tamper-evident: an edit, a deletion, or a reordering breaks its chain. A rewrite with the key, or a cut-off tail, only shows against a head hash kept somewhere the agent cannot reach. burgee prints the head when it exits (`burgee: ledger … N records, head <hash>`) and `burgee --verify-ledger` prints it too. Ship it off the machine, for example:

```sh
burgee --verify-ledger /var/lib/burgee/decisions.jsonl | awk '/head/ {print $2}' | logger -t burgee-ledger   # system log
burgee --verify-ledger decisions.jsonl | awk '/head/ {print $2}' | ssh logs@other-host 'cat >> burgee-heads.txt'
```

Each run also starts with a `self_pinned` record: the SHA-256 digest of the settings and program files that run used. Two runs of the same release with the same settings have the same digest.

## What this still does not cover

- Third-party packages burgee loads (the ACP SDK, Zod, OpenTelemetry), Node.js itself, and the agent's own settings are not pinned. Setup 1 and 2 put the installed packages under root's ownership too, which covers writes by the agent's user; the self-check does not hash them.
- A change made before burgee starts is not detected by the self-check; it pins whatever is there. Check a release before you install it ([VERIFY.md](VERIFY.md)).
- root, or anyone who can use `sudo` as root, can change anything. These setups stop the agent's user, not an administrator.
