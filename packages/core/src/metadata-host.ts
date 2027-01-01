/* Cloud instance metadata addresses, in every spelling a URL parser accepts (1.2, 2026-12-15). Pure: no I/O, no clock.

   The addresses, each from the provider's own docs:
     169.254.169.254: AWS, Azure, Google Cloud, Oracle Cloud, OpenStack, and others;
     169.254.170.2: the AWS ECS task credential address;
     169.254.170.23 and fd00:ec2::23: the Amazon EKS Pod Identity Agent, which hands a pod its role's credentials
       (https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html, pod-id-agent-setup.html);
     fd00:ec2::254: AWS over IPv6 (https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instancedata-data-retrieval.html);
     fd20:ce::254: Google Cloud on IPv6-only VMs (https://docs.cloud.google.com/compute/docs/metadata/querying-metadata);
     fd00:c1::a9fe:a9fe: Oracle Cloud on IPv6-only VNICs (https://docs.oracle.com/en-us/iaas/Content/Compute/Tasks/gettingmetadata.htm);
     metadata.google.internal: Google Cloud's name for it.

   An IPv4 host is read the way inet_aton and URL parsers (curl, WHATWG URL) read it: one to four parts, each decimal, hex
   (0x), or octal (a leading 0), the last part filling the bytes left, so 2852039166, 0xa9fea9fe, 0251.0376.0251.0376,
   0xa9.0xfe.0xa9.0xfe, 169.254.43518, and 169.16689662 are all 169.254.169.254. A part with a leading 0 is also tried as
   decimal, since some parsers read 0254 as 254; that can only flag more. An IPv6 host is expanded to its eight groups
   (zone removed), so fd00:0ec2:0:0::254 matches, and an IPv4-mapped one (::ffff:169.254.169.254, ::ffff:a9fe:a9fe) is
   read as its IPv4 address. Percent escapes in a host are decoded first, as a WHATWG URL parser does. Other link-local
   addresses (169.254.0.0/16) are not metadata and are left alone. Splits, fixed-length scans, and anchored patterns with
   one bounded quantifier each, so time grows with the input's length. */

const METADATA_V4: ReadonlySet<number> = new Set([0xa9fea9fe, 0xa9feaa02, 0xa9feaa17]);
const METADATA_V6: ReadonlySet<string> = new Set(["fd00:ec2:0:0:0:0:0:254", "fd00:ec2:0:0:0:0:0:23", "fd20:ce:0:0:0:0:0:254", "fd00:c1:0:0:0:0:a9fe:a9fe"]);
const METADATA_NAMES: ReadonlySet<string> = new Set(["metadata.google.internal"]);
const MAX_HOST = 256;

/* The values one IPv4 part can mean: hex, octal (and, with a leading 0, decimal too), or decimal. Empty when invalid. */
function partValues(p: string): number[] {
  if (/^0x[0-9a-f]{0,64}$/i.test(p)) {
    const d = p.slice(2).replace(/^0+/, "");
    return d.length <= 8 ? [d ? parseInt(d, 16) : 0] : [];
  }
  if (!/^[0-9]{1,64}$/.test(p)) return [];
  const d = p.replace(/^0+/, "");
  const out: number[] = [];
  if (d.length <= 10) out.push(d ? Number(d) : 0);
  if (p.length > 1 && p.startsWith("0") && /^[0-7]+$/.test(p) && d.length <= 11) out.push(d ? parseInt(d, 8) : 0);
  return [...new Set(out)];
}

/* Every 32-bit address an IPv4 host spelling can mean (at most 16), or none. */
function ipv4Values(host: string): number[] {
  const parts = host.split(".");
  if (parts.length < 1 || parts.length > 4) return [];
  let acc: number[] = [0];
  for (let i = 0; i < parts.length; i++) {
    const vals = partValues(parts[i]!);
    if (!vals.length) return [];
    const last = i === parts.length - 1;
    const bytesLeft = 4 - i;
    const max = last ? 2 ** (8 * bytesLeft) - 1 : 255;
    const ok = vals.filter((v) => v <= max);
    if (!ok.length) return [];
    acc = acc.flatMap((a) => ok.map((v) => (last ? a + v : a + v * 2 ** (8 * (3 - i)))));
  }
  return acc;
}

/* The eight groups of an IPv6 address, lower case without leading zeros, or undefined. */
function ipv6Groups(host: string): string[] | undefined {
  let h = host;
  const zone = h.indexOf("%");
  if (zone >= 0) h = h.slice(0, zone);
  if (!h.includes(":")) return undefined;
  const lastColon = h.lastIndexOf(":");
  const v4 = h.slice(lastColon + 1);
  if (v4.includes(".")) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
    if (!m) return undefined;
    const b = m.slice(1).map(Number);
    if (b.some((x) => x > 255)) return undefined;
    h = `${h.slice(0, lastColon + 1)}${((b[0]! << 8) | b[1]!).toString(16)}:${((b[2]! << 8) | b[3]!).toString(16)}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return undefined;
  const groups = (s: string) => (s === "" ? [] : s.split(":"));
  const head = groups(halves[0]!);
  const back = halves.length === 2 ? groups(halves[1]!) : [];
  if ([...head, ...back].some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return undefined;
  const have = head.length + back.length;
  if (halves.length === 1 ? have !== 8 : have > 7) return undefined;
  const fill = Array<string>(8 - have).fill("0");
  return [...head, ...fill, ...back].map((g) => g.toLowerCase().replace(/^0+(?=.)/, ""));
}

/* Is this host (as urlHost gives it: lower case, no brackets, no trailing dot) a cloud metadata address? */
export function isMetadataAddress(hostIn: string | undefined): boolean {
  if (hostIn === undefined || hostIn === "" || hostIn.length > MAX_HOST) return false;
  let host = hostIn.toLowerCase();
  if (!host.includes(":") && host.includes("%")) host = host.replace(/%([0-9a-f]{2})/g, (_m, x: string) => String.fromCharCode(parseInt(x, 16))).toLowerCase();
  host = host.replace(/\.$/, "");
  if (METADATA_NAMES.has(host)) return true;
  const g = ipv6Groups(host);
  if (g) {
    if (METADATA_V6.has(g.join(":"))) return true;
    if (g.slice(0, 5).every((x) => x === "0") && g[5] === "ffff") return METADATA_V4.has(parseInt(g[6]!, 16) * 65536 + parseInt(g[7]!, 16));
    return false;
  }
  return ipv4Values(host).some((v) => METADATA_V4.has(v));
}
