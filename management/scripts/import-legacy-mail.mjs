let db;
try {
  const [filename, ...extra] = process.argv.slice(2);
  if (!filename || extra.length) throw new Error('需要唯一的旧服务配置文件参数');
  const { loadConfig } = await import('../apps/server/dist/config.js');
  const { createDb } = await import('../apps/server/dist/db.js');
  const { importLegacyMail } = await import('../apps/server/dist/legacy-mail-import.js');
  const config = loadConfig();
  db = createDb(config);
  const result = await importLegacyMail(db, config.CONFIG_ENCRYPTION_KEY, filename);
  console.log(JSON.stringify({ ok: true, ...result }));
} catch {
  console.error('旧邮件配置导入未完成，请核对私有来源、数据库初始化和加密密钥；凭据未输出，已有后台配置不会覆盖。');
  process.exitCode = 1;
} finally {
  try { await db?.end(); }
  catch { console.error('旧邮件配置导入连接未能正常关闭，请检查部署状态；凭据未输出。'); process.exitCode = 1; }
}
