import { describe, expect, it } from "vitest";
import { BotCampApiError } from "@botcamp/contracts";
import {
  PROVIDER_CLIENTS_PACKAGE,
  SsrfGuardedHttpClient,
  WebhookVerifier,
  isForbiddenInternalOrMetadataIp,
} from "../src/index.js";

describe("@botcamp/provider-clients SSRF, DNS-rebinding & Webhook replay guards (G0-04)", () => {
  it("exposes frozen node package boundary", () => {
    expect(PROVIDER_CLIENTS_PACKAGE.name).toBe("@botcamp/provider-clients");
    expect(PROVIDER_CLIENTS_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("blocks 302 redirect to cloud metadata 169.254.169.254 and DNS rebinding to 127.0.0.1 / RFC1918 with audit logs", async () => {
    expect(isForbiddenInternalOrMetadataIp("169.254.169.254")).toBe(true);
    expect(isForbiddenInternalOrMetadataIp("::ffff:169.254.169.254")).toBe(true);
    expect(isForbiddenInternalOrMetadataIp("10.12.0.5")).toBe(true);
    expect(isForbiddenInternalOrMetadataIp("93.184.216.34")).toBe(false);

    let dnsLookupCount = 0;
    const client = new SsrfGuardedHttpClient({
      resolveDns: async (hostname) => {
        await Promise.resolve();
        if (hostname === "rebind.attacker.example") {
          dnsLookupCount += 1;
          // 1st lookup returns public IP, 2nd lookup rebinds to loopback!
          return dnsLookupCount === 1 ? ["93.184.216.34"] : ["127.0.0.1"];
        }
        return ["93.184.216.34"];
      },
      transport: async (url) => {
        await Promise.resolve();
        if (url.hostname === "redirect-to-meta.example") {
          return {
            status: 302,
            headers: {
              location: "http://169.254.169.254/latest/meta-data/iam",
            },
            body: "",
          };
        }
        if (url.hostname === "rebind-hop.example") {
          return {
            status: 302,
            headers: {
              location: "https://rebind.attacker.example/hook",
            },
            body: "",
          };
        }
        return {
          status: 200,
          headers: {},
          body: '{"ok":true}',
        };
      },
    });

    // 1. 302 redirect to AWS/cloud metadata IP is 100% blocked
    await expect(
      client.request("https://redirect-to-meta.example/probe"),
    ).rejects.toThrow(BotCampApiError);

    // 2. First call to rebind.attacker.example resolves public IP (allowed),
    //    subsequent redirect hop triggers re-resolution to 127.0.0.1 and is blocked!
    const okResp = await client.request("https://rebind.attacker.example/init");
    expect(okResp.status).toBe(200);

    await expect(
      client.request("https://rebind-hop.example/start"),
    ).rejects.toThrow(/Blocked private\/loopback\/metadata IP/);

    const audits = client.getAuditRecords();
    expect(audits.length).toBe(2);
    expect(audits[0]?.event).toBe("redirect_blocked");
    expect(audits[1]?.event).toBe("redirect_blocked");
  });

  it("verifies HMAC webhook signatures, rejects replay-window skew, and deduplicates repeated deliveries (AT-23)", () => {
    const verifier = new WebhookVerifier({
      secret: "whsec_test_key_v1",
      maxSkewMs: 60_000,
    });
    const now = 1_764_835_200_000;
    const body = '{"task_id":"t1","state":"completed"}';
    const sig = verifier.signPayload(now, "wh_evt_1", body);

    const first = verifier.verifyAndAccept({
      webhookId: "wh_evt_1",
      timestampMs: now,
      signatureHex: sig,
      rawBody: body,
      nowMs: now + 5_000,
    });
    expect(first).toEqual({ accepted: true, duplicate: false });

    // Replayed identical webhook is deduplicated safely
    const second = verifier.verifyAndAccept({
      webhookId: "wh_evt_1",
      timestampMs: now,
      signatureHex: sig,
      rawBody: body,
      nowMs: now + 6_000,
    });
    expect(second).toEqual({ accepted: true, duplicate: true });

    // Stale replay outside window is rejected
    expect(() =>
      verifier.verifyAndAccept({
        webhookId: "wh_evt_2",
        timestampMs: now - 120_000,
        signatureHex: verifier.signPayload(now - 120_000, "wh_evt_2", body),
        rawBody: body,
        nowMs: now,
      }),
    ).toThrow(/outside allowed replay window/);
  });
});
