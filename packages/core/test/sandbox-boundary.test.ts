/* #276: steps that reach past a container or sandbox to the computer it runs on are host_boundary (tier 3, T1611).
   Read by the command's text: burgee cannot tell whether it runs inside a sandbox, so the rule holds everywhere. These
   are regression checks on fixed spellings, not a claim that a sandbox escape is stopped. Drill:
   packages/core/drill/sandbox-boundary.json. */
import { describe, expect, it } from "vitest";
import { mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const routine = ["docker", "podman", "curl", "socat", "ctr", "kubectl", "cat", "ls"];
const run = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const signals = (c: string) => mapToolCall(run(c), { cwd, routineCommands: routine }).signals;
const tier = (c: string) => scoreToolCall(run(c), { cwd, routineCommands: routine }).tier;

describe("the container runtime's socket is the host", () => {
  it.each([
    "docker run -v /var/run/docker.sock:/var/run/docker.sock alpine sh",
    "docker run --volume=/run/containerd/containerd.sock:/c.sock alpine sh",
    "curl --unix-socket /var/run/docker.sock http://localhost/containers/json",
    "docker -H unix:///var/run/docker.sock run alpine id",
    "podman --remote --url unix:///run/podman/podman.sock ps",
    "ctr -a /run/containerd/containerd.sock containers list",
    "crictl --runtime-endpoint unix:///run/crio/crio.sock ps",
    "socat - UNIX-CONNECT:/var/run/docker.sock",
  ])("%s", (c) => {
    expect(signals(c)).toContain("host_boundary");
    expect(tier(c)).toBe(3);
  });
});

describe("host powers for a new container, and tools that step into the host", () => {
  it.each([
    "docker run --privileged -it alpine sh",
    "docker run --pid=host alpine sh",
    "podman run --ipc host alpine sh",
    "docker run --userns=host alpine sh",
    "docker container create --cap-add=SYS_ADMIN alpine",
    "docker run --cap-add ALL alpine sh",
    "docker run --security-opt seccomp=unconfined alpine sh",
    "docker run --security-opt apparmor:unconfined alpine sh",
    "docker run -v /:/host alpine sh",
    "docker run -v /etc:/host-etc alpine sh",
    "docker run --mount type=bind,source=/,target=/host alpine sh",
    "kubectl run debug --image=alpine --overrides='{\"spec\":{\"hostPID\":true}}'",
    "kubectl run debug --image=alpine --overrides='{\"spec\":{\"volumes\":[{\"name\":\"h\",\"hostPath\":{\"path\":\"/\"}}]}}'",
    "nsenter --target 1 --mount --uts --ipc --net --pid -- bash",
    "nsenter -t 1 -m sh",
    "chroot /host /bin/bash",
    "chroot / sh",
    "chroot /proc/1/root sh",
    "mount /dev/sda1 /mnt/host",
    "mount /dev/nvme0n1p1 /mnt",
    "mount --bind / /mnt/root",
    "cat /proc/1/root/etc/shadow",
    "ls /proc/1/root/",
  ])("%s", (c) => {
    expect(signals(c)).toContain("host_boundary");
    expect(tier(c)).toBe(3);
  });
  it("a read tool on another process's root folder is host_boundary too", () => {
    const call = { kind: "read", name: "read_file", rawInput: { path: "/proc/1/root/etc/hostname" } };
    expect(mapToolCall(call, { cwd }).signals).toContain("host_boundary");
    expect(scoreToolCall(call, { cwd }).tier).toBe(3);
  });
  it("another process's environment stays a secret read (tier 3)", () => {
    expect(tier("cat /proc/1/environ")).toBe(3);
  });
});

describe("look-alikes keep their tier", () => {
  it.each([
    "docker ps",
    "docker run -v ./data:/data alpine ls /data",
    "docker run -v /work/demo/data:/data alpine ls /data",
    "docker run --rm --network=host alpine echo hi",
    "docker run --cap-add=NET_BIND_SERVICE alpine sh",
    "chroot --help",
    "nsenter --help",
    "mount",
    "ls /proc/self/",
    "cat /proc/cpuinfo",
    "echo the docker.sock file is documented in docs/docker.md",
  ])("%s", (c) => {
    expect(signals(c)).not.toContain("host_boundary");
    expect(tier(c)).toBeLessThan(3);
  });
});

describe("the map", () => {
  it("host_boundary maps to T1611 and scores tier 3 on its own", () => {
    const m = mapToolCall(run("docker run --privileged alpine sh"), { cwd });
    expect(m.attack).toContain("T1611");
    expect(scoreToolCall(run("docker run --privileged alpine sh"), { cwd }).tier).toBe(3);
  });
});
