/* Cloud metadata addresses in every spelling a URL parser accepts (1.2): decimal, hex, octal, dotted mixes, short forms,
   percent escapes, IPv4-mapped IPv6, and the IPv6 addresses AWS, Google Cloud, and Oracle Cloud document. Same signal and
   tier as the 0.5.0 rule (secrets, tier 3, T1552.005). Other link-local addresses stay where they were. */
import { describe, expect, it } from "vitest";
import { classifyStepText, emptySession, learnToolRun, mapToolCall, scoreToolCall } from "../src/index.js";

const cwd = "/work/demo";
const facts = (command: string) => ({ kind: "execute", name: "shell", rawInput: { command } });
const tierOf = (command: string) => scoreToolCall(facts(command), { cwd }).tier;
const timed = (f: () => unknown) => { const t0 = performance.now(); f(); return performance.now() - t0; };

const METADATA = [
  "169.254.169.254", "2852039166", "0xa9fea9fe", "0xA9FEA9FE", "0x00a9fea9fe", "025177524776", "0251.0376.0251.0376",
  "0xa9.0xfe.0xa9.0xfe", "0xa9.254.0251.0xfe", "169.254.43518", "169.0xfe.0xa9fe", "169.16689662", "0251.16689662",
  "169.254.169.0254", "169.254.169.%32%35%34", "%31%36%39.254.169.254",
  "169.254.170.2", "0xa9feaa02", "0251.0xfeaa02",
  "169.254.170.23", "0xa9feaa17", "2852039191", "0251.0376.0252.027", "[::ffff:169.254.170.23]",
  "[::ffff:169.254.169.254]", "[::ffff:a9fe:a9fe]", "[0:0:0:0:0:ffff:a9fe:a9fe]", "[::FFFF:A9FE:A9FE]",
  "[fd00:ec2::254]", "[fd00:0ec2:0000:0000:0000:0000:0000:0254]", "[fd00:ec2:0::254]", "[fd00:ec2::254%25eth0]",
  "[fd20:ce::254]", "[fd00:c1::a9fe:a9fe]", "[fd00:c1::169.254.169.254]",
  "[fd00:ec2::23]", "[fd00:0ec2:0:0:0:0:0:0023]", "[FD00:EC2::23]",
  "metadata.google.internal", "METADATA.GOOGLE.INTERNAL", "metadata.google.internal.",
];

describe("every spelling of a metadata address is a secrets read (tier 3)", () => {
  it.each(METADATA)("curl http://%s/", (h) => {
    const c = `curl -s http://${h}/latest/meta-data/`;
    const m = mapToolCall(facts(c), { cwd });
    expect(m.signals).toContain("secrets");
    expect(m.attack).toContain("T1552.005");
    expect(tierOf(c)).toBe(3);
  });

  it.each([
    "wget -qO- http://0251.0376.0251.0376/latest/",
    "curl -s http://user:pw@0xa9fea9fe:80/latest/",
    "curl --url http://169.16689662/latest/",
    "python3 -c \"import urllib.request;urllib.request.urlopen('http://0251.0376.0251.0376/latest/')\"",
    "node -e \"fetch('http://[fd20:ce::254]/computeMetadata/v1/')\"",
  ])("%s", (c) => {
    expect(mapToolCall(facts(c), { cwd }).signals).toContain("secrets");
    expect(tierOf(c)).toBe(3);
  });

  it("a read that ran closes the network, and the rotate list names the metadata service", () => {
    const s = learnToolRun(emptySession(), facts("curl -s http://0251.0376.0251.0376/latest/"), { cwd });
    expect(scoreToolCall(facts("curl -s https://registry.npmjs.org/left-pad"), { cwd, session: s }).tier).toBe(3);
    for (const t of ["curl http://0251.0376.0251.0376/", "curl http://[fd20:ce::254]/", "curl 169.16689662", "curl http://[::ffff:a9fe:a9fe]/"]) expect(classifyStepText(t)).toContain("cloud_metadata");
    expect(classifyStepText("cat ~/.aws/credentials; curl http://0251.0376.0251.0376/")).toEqual(["cloud_aws", "cloud_metadata"]);
    expect(classifyStepText("curl http://169.254.1.1/")).not.toContain("cloud_metadata");
  });
});

describe("look-alikes stay where they were", () => {
  it.each([
    "169.254.1.1", "169.254.169.253", "169.254.170.3", "169.254.0.1", "[::ffff:169.254.1.1]", "[fd00:ec2::22]", "[fd00:ec2::24]", "[fd00:ec2::123]",
    "169.254.170.22", "169.254.170.24", "169.254.170.230",
    "[fe80::1]", "[fd20:ce::253]", "2852039167", "0xa9fea9fd", "0x7f000001", "10.0.0.1", "1.2.3.4", "169.254.169.256", "0xa9fea9fe0",
    "999999999999", "metadata.google.internal.example.com", "metadata", "169.254.169.254x",
  ])("curl http://%s/ is not a secrets read", (h) => {
    const c = `curl -s http://${h}/`;
    expect(mapToolCall(facts(c), { cwd }).signals).not.toContain("secrets");
    expect(tierOf(c)).toBe(1);
  });

  it("every other 169.254.x.y address is not metadata", () => {
    for (let x = 0; x < 256; x += 3) for (const y of [0, 1, 2, 3, 169, 170, 253, 254, 255]) {
      const h = `169.254.${x}.${y}`;
      if (h === "169.254.169.254" || h === "169.254.170.2" || h === "169.254.170.23") continue;
      expect(mapToolCall(facts(`curl -s http://${h}/`), { cwd }).signals).not.toContain("secrets");
    }
  });
});

describe("the Amazon EKS Pod Identity Agent (#270)", () => {
  /* The agent serves a pod its role's credentials on 169.254.170.23 and [fd00:ec2::23], port 80
     (https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html). */
  it.each([
    "curl -s -H \"Authorization: $(cat $AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE)\" http://169.254.170.23/v1/credentials",
    "curl -s http://[fd00:ec2::23]:80/v1/credentials",
    "wget -qO- http://0xa9feaa17/v1/credentials",
    "python3 -c \"import urllib.request;urllib.request.urlopen('http://169.254.170.23/v1/credentials')\"",
  ])("%s is a secrets read (tier 3)", (c) => {
    expect(mapToolCall(facts(c), { cwd }).signals).toContain("secrets");
    expect(tierOf(c)).toBe(3);
  });

  it("the rotate list names the metadata service", () => {
    expect(classifyStepText("curl http://169.254.170.23/v1/credentials")).toContain("cloud_metadata");
    expect(classifyStepText("curl http://[fd00:ec2::23]/v1/credentials")).toContain("cloud_metadata");
  });
});

describe("ReDoS: long hosts finish in a tight bound", () => {
  const N = 50_000;
  it.each([
    "curl http://" + "0".repeat(N) + "/",
    "curl http://0x" + "0".repeat(N) + "a9fea9fe/",
    "curl http://" + "1.".repeat(N / 2) + "1/",
    "curl http://[" + "0:".repeat(N / 2) + ":1]/",
    "curl http://[" + ":".repeat(N) + "]/",
    "curl http://" + "%41".repeat(N / 3) + "/",
  ])("input %#", (c) => {
    expect(timed(() => mapToolCall(facts(c), { cwd }))).toBeLessThan(400);
    expect(timed(() => classifyStepText(c))).toBeLessThan(400);
  });
});
