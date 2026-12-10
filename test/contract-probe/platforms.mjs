/** 配置一个平台，在其下注册一个小程序，启动其授权，并同时移除两者 */
export async function platformStage(probe, console, application) {
  const api = console.api("admin");
  const body = {
    kind: "wechat",
    name: "Contract platform",
    enabled: true,
    revision: 0,
    configuration: { component_app_id: "wx00112233445566aa" },
    secrets: {
      component_secret: "contract-component-secret",
      callback_token: "contractCallbackToken",
      encoding_aes_key: "A".repeat(43),
    },
  };
  const platform = await probe.returns(api, "postAdminPlatforms", { body });
  const params = { id: platform?.id ?? "missing" };
  await probe.returns(api, "getAdminPlatforms", { query: { page: 1 } });
  await delegationStage(probe, api, application);

  const retired = {
    ...body,
    enabled: false,
    revision: platform?.revision ?? 0,
    secrets: {},
  };
  const saved = await probe.returns(api, "patchAdminPlatformsById", {
    params,
    body: retired,
  });
  const removal = { revision: saved?.revision ?? 0 };
  await probe.returns(api, "deleteAdminPlatformsById", {
    params,
    body: removal,
  });
}

/** 注册由平台管理的小程序，启动其授权，断开连接并删除它 */
async function delegationStage(probe, api, application) {
  const registration = {
    platform: "wechat",
    app_id: "wx0011223344556677",
    client_id: application,
    name: "Contract mini-program",
  };
  const connection = await probe.returns(api, "postAdminMiniPrograms", {
    body: registration,
  });
  const params = { id: connection?.id ?? "missing" };

  const query = {
    page: 1,
    page_size: 50,
    q: registration.name,
    sort: "name_ascending",
    platform: registration.platform,
  };
  const listed = await probe.returns(api, "getAdminMiniPrograms", { query });
  if (
    listed?.page !== 1 ||
    listed?.page_size !== 50 ||
    !Array.isArray(listed.items) ||
    !listed.items.some((item) => item.id === params.id)
  ) {
    probe.problems.push("the filtered mini-program page omitted the new delegated connection");
  }
  await probe.returns(api, "postAdminMiniProgramsByIdAuthorize", { params });

  // 只有平台确认了授权，因此激活确认表示没有确认授权
  const body = {
    app_id: registration.app_id,
    authority_epoch: connection?.authority_epoch ?? 0,
  };
  const unconfirmed = "platform_authorisation_changed";
  await probe.refuses(api, "postAdminMiniProgramsByIdActivate", unconfirmed, {
    params,
    body,
  });
  await probe.returns(api, "postAdminMiniProgramsByIdDisconnect", { params });
  await probe.returns(api, "deleteAdminMiniProgramsById", { params });
}

/** 注册并替换小程序凭据，并验证绑定的应用是否保留 */
export async function ownedMiniProgramStage(probe, console) {
  const api = console.api("admin");
  const credentials = {
    platform: "wechat",
    app_id: "wx8899001122334455",
    app_secret: "c".repeat(32),
  };
  const body = {
    name: "Contract mini-program application",
    kind: "public",
    application_type: "wechat_mini",
    mini_program: credentials,
  };
  const created = await probe.returns(api, "postAdminClients", { body });
  const params = { id: created?.client_id ?? "missing" };
  const query = { page: 1, platform: "wechat" };
  const listed = await probe.returns(api, "getAdminClientsByIdMiniPrograms", {
    params,
    query,
  });

  const current = listed?.items?.[0];
  const replacement = {
    ...credentials,
    connection_id: current?.id,
    authority_epoch: current?.authority_epoch,
  };
  await probe.returns(api, "postAdminClientsByIdMiniProgramsDirect", {
    params,
    body: replacement,
  });
  await probe.refuses(
    api,
    "deleteAdminClientsById",
    "platform_connection_retained",
    { params },
    { recordsCoverage: false },
  );
}

/** 从列表中读取发现的应用的版本 */
async function discoveredVersion(probe, api, id) {
  const listed = await probe.returns(api, "getAdminDynamicClients", {
    query: { page: 1 },
  });
  return listed?.items?.find((item) => item.id === id)?.version ?? 0;
}

/** 从元数据列表中列出发现的应用，选择其中一个应用进行阻止，然后释放并删除该应用 */
export async function dynamicApplicationStage(probe, console) {
  const api = console.api("admin");
  const params = { id: probe.fixture.dynamic_application };
  const version = await discoveredVersion(probe, api, params.id);
  const block = { version, blocked: true };
  await probe.returns(api, "patchAdminDynamicClientsById", {
    params,
    body: block,
  });

  // 被阻止的应用会被保留，因此在删除之前会先释放
  const release = {
    version: await discoveredVersion(probe, api, params.id),
    blocked: false,
  };
  await probe.returns(api, "patchAdminDynamicClientsById", {
    params,
    body: release,
  });
  const removal = { version: await discoveredVersion(probe, api, params.id) };
  await probe.returns(api, "deleteAdminDynamicClientsById", {
    params,
    body: removal,
  });
}
