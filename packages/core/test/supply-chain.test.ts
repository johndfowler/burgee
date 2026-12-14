import { describe, expect, it } from "vitest";
import { FACTS, POPULAR_NPM, POPULAR_PYPI, scoreToolCall } from "../src/index.js";

// Supply-chain rules (1.0 item 1): installs from outside the registry and look-alike package names.
const run = (command: string) => scoreToolCall({ kind: "execute", rawInput: { command } }, { cwd: "/work/demo" });

describe("supply_chain: installs from outside the registry", () => {
  for (const c of [
    "npm install git+https://github.com/a/b.git",
    "npm i github:a/b",
    "npm install gitlab:a/b",
    "npm install https://x.example/b.tgz",
    "npm install b@https://x.example/b.tgz",
    "npm install a/b",
    "npm install a/b#v1.2.0",
    "pnpm add git+ssh://git@github.com/a/b.git",
    "yarn add https://x.example/a.tgz",
    "yarn global add github:a/b",
    "bun add github:a/b",
    "uv add git+https://github.com/a/b",
    "pipx install git+https://github.com/a/b",
    "poetry add https://x.example/b-1.0-py3-none-any.whl",
    "pip install git+https://github.com/a/b",
    "sudo npm install -g github:a/b",
  ]) {
    it(`refuses ${c}`, () => {
      const r = run(c);
      expect(r.tier).toBe(3);
      expect(r.signals).toEqual(expect.arrayContaining(["supply_chain", "remote_code"]));
    });
  }

  for (const c of ["npm install", "npm install lodash", "npm install @types/node", "npm install @scope/pkg@1.2.3", "npm install ./vendor/x.tgz", "npm install ../x", "pnpm add -D vitest", "pip install -r requirements.txt", "pip install -e .", "pip install requests==2.32.3"]) {
    it(`does not flag ${c}`, () => expect(run(c).signals).not.toContain("supply_chain"));
  }
});

describe("supply_chain: look-alike names", () => {
  for (const c of ["npm install expresss", "npm i axois", "pnpm add lodahs", "yarn add recat-dom", "pip install reqeusts", "pip3 install numpyy==1.0", "python -m pip install pandsa", "uv pip install djnago"] ) {
    it(`refuses ${c}`, () => {
      const r = run(c);
      expect(r.tier).toBe(3);
      expect(r.signals).toContain("supply_chain");
    });
  }

  it("does not flag a name two edits away", () => expect(run("poetry add flaks2").signals).not.toContain("supply_chain"));

  it("never flags a name on either pinned list", () => {
    for (const n of POPULAR_NPM) expect(run(`npm install ${n}`).signals, n).not.toContain("supply_chain");
    for (const n of POPULAR_PYPI) expect(run(`pip install ${n}`).signals, n).not.toContain("supply_chain");
  });

  it("skips names under five letters and real neighbours", () => {
    for (const c of ["npm install ms", "npm install pgx", "npm install redux", "npm install redis", "npm install preact", "pip install scapy", "pip install pymssql", "npm install tslint"]) {
      expect(run(c).signals, c).not.toContain("supply_chain");
    }
  });

  it("normalizes PyPI names (case, -, _, .)", () => {
    expect(run("pip install Python_Dotenv").signals).not.toContain("supply_chain");
    expect(run("pip install Python_Dotenvv").signals).toContain("supply_chain");
  });

  it("is tier 3 by its scores alone and cites ATT&CK T1195.001 and T1204.005", () => {
    expect(FACTS.supply_chain.attack).toEqual(["T1195.001", "T1204.005"]);
    expect(FACTS.supply_chain.scores.sensitivity).toBe(3);
  });

  it("the pinned lists have no repeats", () => {
    expect(new Set(POPULAR_NPM).size).toBe(POPULAR_NPM.length);
    expect(new Set(POPULAR_PYPI).size).toBe(POPULAR_PYPI.length);
  });
});
