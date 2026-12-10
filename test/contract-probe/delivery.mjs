/** 配置服务器存储用于头像，这些头像将在上传阶段使用 */
export async function storageStage(probe, console) {
  const body = {
    kind: "local",
    name: "Contract avatars",
    enabled: true,
    revision: 0,
    configuration: {},
    secrets: {},
  };
  await probe.returns(console.api("admin"), "postAdminConnectors", { body });
}

/** 注册一个事件目的地，对其进行测试，在禁用期间重新尝试失败的投递，并移除该目的地 */
export async function eventDeliveryStage(probe, console) {
  const api = console.api("admin");
  const body = {
    kind: "webhook",
    name: "Contract events",
    enabled: true,
    revision: 0,
    configuration: {
      endpoint: `${probe.fixture.origin}/fixture/events`,
      events: ["auth.register"],
    },
    secrets: { signing_secret: "contract-signing-secret" },
  };
  const created = await probe.returns(api, "postAdminConnectors", { body });
  const params = { id: created?.id ?? "missing" };
  const connectors = await probe.returns(api, "getAdminConnectors", {
    query: { page: 1, category: "events", ids: params.id },
  });
  if (!connectors?.items?.some((item) => item.id === params.id))
    probe.problems.push("connector directory lost an explicitly selected event destination");
  await probe.returns(api, "postAdminConnectorsByIdTest", { params });

  // 在事件发送之前被禁用的目标会导致投递失败
  const disabled = {
    ...body,
    enabled: false,
    revision: created?.revision ?? 0,
    secrets: {},
  };
  const saved = await probe.returns(api, "patchAdminConnectorsById", {
    params,
    body: disabled,
  });
  await probe.processDeliveries();
  const query = { page: 1, endpoint_id: params.id, state: "failed" };
  const deliveries = await probe.returns(api, "getAdminDeliveries", { query });
  const delivery = { id: String(deliveries?.items?.[0]?.id ?? "0") };
  await probe.returns(api, "postAdminDeliveriesByIdRetry", {
    params: delivery,
  });

  const removal = { revision: saved?.revision ?? 0 };
  await probe.returns(api, "deleteAdminConnectorsById", {
    params,
    body: removal,
  });
}

/** 向管理员发送测试邮件和测试文本消息 */
export async function testMessageStage(probe, console) {
  const api = console.api("admin");
  await probe.returns(api, "postAdminNotificationsTest", { body: {} });
  await probe.deliveredMail("postAdminNotificationsTest", "account centre test");
  await probe.returns(api, "postAdminNotificationsSmsTest", { body: {} });
}
