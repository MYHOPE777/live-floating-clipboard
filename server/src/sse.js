// SSE 实时推送广播中心：当后台修改话术、清空话术或调整排班时，1 秒内通知在线手机端

const clients = new Set();

export function addSseClient(res, userId, onHeartbeat = null) {
  const client = { res, userId: Number(userId) || 0 };
  clients.add(client);

  // Send initial connected event
  res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: heartbeat ${Date.now()}\n\n`);
      if (typeof onHeartbeat === 'function') onHeartbeat();
    } catch {
      clearInterval(heartbeat);
      clients.delete(client);
    }
  }, 25000);

  res.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(client);
  });
}

export function broadcastScriptsUpdated(reason = 'updated', targetUserIds = null) {
  const payload = JSON.stringify({
    reason,
    ts: Date.now(),
  });
  const targetSet = Array.isArray(targetUserIds)
    ? new Set(targetUserIds.map((id) => Number(id)))
    : null;

  for (const client of clients) {
    if (targetSet && !targetSet.has(client.userId)) continue;
    try {
      client.res.write(`event: scripts_updated\ndata: ${payload}\n\n`);
    } catch {
      clients.delete(client);
    }
  }
}

export function broadcastIpBlocked(targetUserIds, info) {
  if (!Array.isArray(targetUserIds) || targetUserIds.length === 0) return;
  const targetSet = new Set(targetUserIds.map((id) => Number(id)));
  const payload = JSON.stringify({
    ...info,
    ts: Date.now(),
  });
  for (const client of clients) {
    if (!targetSet.has(client.userId)) continue;
    try {
      client.res.write(`event: ip_blocked\ndata: ${payload}\n\n`);
    } catch {
      clients.delete(client);
    }
  }
}

export function getOnlineClientCount() {
  return clients.size;
}
