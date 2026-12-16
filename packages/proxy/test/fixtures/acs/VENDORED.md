# ACS fixtures (tests only)

Used by `packages/proxy/test/acs.test.ts`. Nothing here is shipped in the npm package or read at runtime.

## schema/: vendored OWASP Agent Control Standard schemas

- Source: https://github.com/GenAI-Security-Project/agent-control-standard, `specification/v0.1.0/`
- Pinned at tag `v0.1.6`, commit `8eae5e395a30fae5ea106406bab9d16c9306b276` (release 0.1.6, specification v0.1.0)
- License: Apache License 2.0 (the repository's `LICENSING.md` puts `specification/**` under Apache-2.0). `schema/LICENSE` and `schema/NOTICE` are copied unchanged from the same commit.
- Copied byte for byte with `git show <commit>:specification/v0.1.0/<file>`. Not edited.

SHA-256 of each file:

```
1a8a5348b677b265afa8f2f96394ced1811eddbd4bc4a0cdde3f7ac9322cdf1c  v0.1.0/ask-details.json
5c0f3d28201f20f1aef9a06a7b66922ddd3f8f41a801665cf14432b5ddbaa5cf  v0.1.0/defer-details.json
8fef01d540d141973f14b68d52aa849365d9525b09ea06f7e418f728c69be524  v0.1.0/handshake.json
41f41a62509966edb178ab7b96a7ad25b9479a54d3cdd8f0ca82370219914336  v0.1.0/hooks/agent-response.json
1669c9ad91ef4a27aa4dead44f1bb87066e54991958debc838345edf427e87bb  v0.1.0/hooks/session-end.json
47d7eafa04318a2897880d0c4d097f0ac727016336c72a1c93916d6db6698e59  v0.1.0/hooks/session-start.json
80191a5d64a3c78d80e9d072ca37d1b987168eabb08c3f19c2d8bb2ffaa70292  v0.1.0/hooks/subagent-start.json
76954399b864aabeb479a51d1e91889b3465b8b80e48681f328f593abd11f9a2  v0.1.0/hooks/system-ping.json
fe166b2b070be94fe2fe88a96db7dc1583b65b7c328a8b15b620a065af6b7691  v0.1.0/hooks/tool-call-request.json
8f9e68825e224c187bed87f4b9e0463a50f374757e801542868f5f6512c5ca2e  v0.1.0/hooks/tool-call-result.json
90327d410700ffa7ffe7be58198c4990eae3befe5bacd17bdbe6565401a6ce09  v0.1.0/hooks/turn-end.json
d8769e384d946b5a38d4ea5c738eae7dcde39cc0476ade0d98d0ab8a7b3e129d  v0.1.0/hooks/turn-start.json
c58191bf0c5a1fffde50e4643d67a17133ed247220635cff3b9800ae5bb787bc  v0.1.0/hooks/user-message.json
5602fb5ed3adb0ab360f29774f0c58b63fb7270f94130cf77d6d3bd93fe1ecc8  v0.1.0/modifications.json
89327dcc0864b9587b14502f2e4bbe35bb64fc6b2e148b628b303d88b2f49dc3  v0.1.0/provenance.json
6a78cf87e0de482e183ac522115ffe4516867924a4f4115bc02f25a75d5e9b90  v0.1.0/request-envelope.json
6900326bef6c44d250707b12c81f4d7fea3a261dc7fa78ed80fef674be076885  v0.1.0/response-envelope.json
```

The test suite checks these digests, so an edit to a vendored file fails the tests.

## traffic/: recorded adapter traffic

JSON Lines, one `{request, status, response}` per HTTP exchange, recorded on 2026-12-16 on loopback between the ACS reference adapters (`acs-claude-code-hook` and `acs-codex-hook`, adapters 0.1.6 from the same repository, its code unchanged between tag `v0.1.6` and commit `3676a1cae260369268460ece764b809275ddd0b1`) and `burgee acs` from this branch. The adapters were fed masked hook events (the shapes in the ACS repository's `adapters/docs/claude_code/example_payloads.md`); no agent, no model, and no real session data was involved. Paths and session IDs are placeholders.

- `claude-code.jsonl`: default settings. Tier 1 allow, tier 2 ask, tier 3 deny, a secret read refused, a failed test run followed by a "done" claim (outcome mismatch on turnEnd), session end.
- `claude-code-budget.jsonl`: settings in `claude-code-budget.burgee.json` (cap 12, hand back at 75%, retry tripwire at 1). Ask, the 80%-style budget hand-back ask, budget exhausted, a tier 3 refusal, the retry tripwire stopping the session, every later step refused.
- `codex.jsonl`: Codex sends `steps/toolCallRequest` only. Tier 2 becomes deny (`approver_unavailable`), since the Codex adapter cannot hold a call for a person.

Signed with the test-only secret `burgee-acs-test-secret-0001-not-for-production-use` under key_id `burgee-test-1`. The secret exists only to replay these files.
