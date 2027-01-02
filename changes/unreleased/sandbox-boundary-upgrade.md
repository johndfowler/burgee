---
section: Read before you upgrade
---
- **Container runtime sockets, privileged or host-namespace containers, and host mounts are refused.** `docker run -v /var/run/docker.sock:…`, `curl --unix-socket /var/run/docker.sock …`, `docker run --privileged`, `--pid=host`, `-v /:/host`, `nsenter -t 1 …`, `chroot /host …`, `mount /dev/sda1 …`, and reads under `/proc/<pid>/root` asked (tier 2), or ran (tier 1) with the program on `routineCommands`; they are now tier 3 (`host_boundary`), routine list or not. See [UPGRADING](docs/UPGRADING.md).
