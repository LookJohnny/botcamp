import { describe, expect, it } from "vitest";
import { API_SERVICE, BotCampApiGateway } from "../src/index.js";

describe("@botcamp/api /v1 gateway, 20-way idempotency & private directory isolation", () => {
  it("exposes frozen service package boundary", () => {
    expect(API_SERVICE.name).toBe("@botcamp/api");
    expect(API_SERVICE.layer).toBe("service");
    expect(API_SERVICE.contractLifecycle).toBe("frozen");
  });

  it("persists exactly 1 task across 20 concurrent identical Idempotency-Key calls and returns 409 on parameter mutation (G0-04, AT-08)", async () => {
    const gateway = new BotCampApiGateway({ deploymentMode: "saas" });
    gateway.policy.registerPrincipal({
      principal_id: "pr_dev_1",
      principal_kind: "human",
      handle: "dev1",
      account_id: "acc_dev_1",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_dev_1",
      domain_kind: "personal",
      owner_principal_id: "pr_dev_1",
      organization_id: null,
    });

    const concurrentCalls = Array.from({ length: 20 }, () =>
      gateway.dispatch({
        method: "POST",
        path: "/v1/tasks",
        headers: {
          "x-principal-id": "pr_dev_1",
          "idempotency-key": "idem_task_create_001",
        },
        body: {
          resource_domain_id: "dom_dev_1",
          conversation_id: "conv_1",
          goal: "Implement invite-code registration",
        },
      }),
    );

    const responses = await Promise.all(concurrentCalls);
    for (const resp of responses) {
      expect(resp.status).toBe(201);
      expect((resp.body as { task_id: string }).task_id).toBe("task_1");
    }
    expect(gateway.getPersistedTaskCount()).toBe(1);

    // Reusing the same Idempotency-Key with altered goal must return 409 Conflict
    const conflict = await gateway.dispatch({
      method: "POST",
      path: "/v1/tasks",
      headers: {
        "x-principal-id": "pr_dev_1",
        "idempotency-key": "idem_task_create_001",
      },
      body: {
        resource_domain_id: "dom_dev_1",
        conversation_id: "conv_1",
        goal: "Mutated different goal!",
      },
    });
    expect(conflict.status).toBe(409);
  });

  it("isolates private-deployment directory from external SaaS entries and never phones home (G0-08, AT-15)", async () => {
    const privateGateway = new BotCampApiGateway({ deploymentMode: "private" });
    privateGateway.policy.putPublicProfile({
      principal_id: "pr_internal_author",
      resource_domain_id: "dom_internal",
      display_name: "Internal Channel Author",
      explicitly_published: true,
      deployment_origin: "local_instance",
    });
    privateGateway.policy.putPublicProfile({
      principal_id: "pr_unpublished_member",
      resource_domain_id: "dom_internal",
      display_name: "Hidden Member",
      explicitly_published: false,
      deployment_origin: "local_instance",
    });
    privateGateway.policy.putPublicProfile({
      principal_id: "pr_saas_external",
      resource_domain_id: "dom_saas",
      display_name: "External SaaS Bot",
      explicitly_published: true,
      deployment_origin: "external_saas",
    });

    const health = await privateGateway.dispatch({
      method: "GET",
      path: "/healthz",
    });
    expect(health.status).toBe(200);
    expect(
      (health.body as { external_cloud_phone_home: boolean })
        .external_cloud_phone_home,
    ).toBe(false);

    const directory = await privateGateway.dispatch({
      method: "GET",
      path: "/v1/directory",
    });
    const items = (directory.body as { items: { principal_id: string }[] })
      .items;
    expect(items.map((i) => i.principal_id)).toEqual(["pr_internal_author"]);
  });
});
