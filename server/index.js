const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const cors = require('cors');
const Database = require('./db');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  },
  transports: ['polling', 'websocket'],
  pingTimeout: 60000,
  pingInterval: 25000
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));

const VALID_VOTE_CHOICES = new Set(['agree', 'disagree', 'neutral']);

function parsePositiveInt(val, fallback, min = 1) {
  const parsed = parseInt(val, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

// Phục vụ frontend đã build tĩnh từ client/dist
const distPath = path.join(__dirname, '../client/dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
}

const PORT = process.env.PORT || 5000;

// Bộ đếm thời gian biểu quyết máy chủ (dựa theo mốc thời gian thực để chống trôi giây)
let votingTimerInterval = null;
let votingEndsAtMs = null;
let lastEmittedSecond = null;

function stopVotingTimer() {
  if (votingTimerInterval) {
    clearInterval(votingTimerInterval);
    votingTimerInterval = null;
  }
  votingEndsAtMs = null;
  lastEmittedSecond = null;
}

function startVotingTimer(sessionId, agendaId, durationSeconds = null) {
  stopVotingTimer();
  const initialSession = Database.getActiveSession();
  const startSec = durationSeconds !== null
    ? Math.max(1, parseInt(durationSeconds, 10) || 30)
    : Math.max(1, parseInt(initialSession?.voting_time_remaining, 10) || 30);

  votingEndsAtMs = Date.now() + startSec * 1000;
  lastEmittedSecond = startSec;

  votingTimerInterval = setInterval(() => {
    const currentSession = Database.getActiveSession();
    if (!currentSession || currentSession.voting_status !== 'voting' || !votingEndsAtMs) {
      stopVotingTimer();
      return;
    }

    const remaining = Math.max(0, Math.ceil((votingEndsAtMs - Date.now()) / 1000));
    if (remaining <= 0) {
      stopVotingTimer();
      Database.updateSessionState(currentSession.id, {
        voting_status: 'locked',
        voting_time_remaining: 0
      });
      const lockAgendaId = agendaId || currentSession.active_agenda_id;
      if (lockAgendaId && Database.getAgendaById(lockAgendaId)) {
        Database.updateAgenda(lockAgendaId, { status: 'locked' });
      }
      console.log(`[Voting Timer] Hết thời gian biểu quyết! Tự động khóa.`);
      broadcastFullState();
    } else if (remaining !== lastEmittedSecond) {
      lastEmittedSecond = remaining;
      // Không đồng bộ full cloud DB mỗi giây khi chỉ đếm ngược để tránh quá tải TiDB/Mongo/PG
      Database.updateSessionState(currentSession.id, {
        voting_time_remaining: remaining
      }, { skipCloudSync: true });
      io.emit('timer_tick', { remaining });
    }
  }, 250);
}

function resumeOrRecoverVotingTimer() {
  const activeSession = Database.getActiveSession();
  if (!activeSession || activeSession.voting_status !== 'voting') return;

  const remaining = parseInt(activeSession.voting_time_remaining, 10);
  if (Number.isFinite(remaining) && remaining > 0) {
    console.log(`[Voting Timer] Khôi phục bộ đếm ngược đang chạy: ${remaining}s`);
    startVotingTimer(activeSession.id, activeSession.active_agenda_id, remaining);
  } else {
    Database.updateSessionState(activeSession.id, {
      voting_status: 'locked',
      voting_time_remaining: 0
    });
    if (activeSession.active_agenda_id && Database.getAgendaById(activeSession.active_agenda_id)) {
      Database.updateAgenda(activeSession.active_agenda_id, { status: 'locked' });
    }
  }
}

// Lấy toàn bộ trạng thái đồng bộ hiện tại
function getFullState() {
  let activeSession = Database.getActiveSession();
  if (!activeSession) return null;

  const agendas = Database.getAgendas(activeSession.id) || [];
  const delegates = Database.getDelegates(activeSession.id) || [];

  // Xử lý an toàn khi Danh mục Chỉ tiêu trống hoặc chỉ tiêu đã chọn bị xóa
  let currentAgenda = null;
  if (agendas.length > 0) {
    if (activeSession.active_agenda_id) {
      currentAgenda = Database.getAgendaById(activeSession.active_agenda_id);
    }
    if (!currentAgenda) {
      currentAgenda = agendas[0];
      activeSession = Database.updateSessionState(activeSession.id, { active_agenda_id: currentAgenda.id }) || activeSession;
    }
  } else {
    // Trường hợp không có chỉ tiêu nào trong danh mục
    if (activeSession.active_agenda_id) {
      activeSession = Database.updateSessionState(activeSession.id, { active_agenda_id: null, voting_status: 'idle' }) || activeSession;
    }
  }

  // Luôn tính toán kết quả & số lượng đại biểu có mặt/vắng mặt chính xác
  const results = Database.calculateResults(currentAgenda ? currentAgenda.id : null, activeSession.id);

  // Tổng hợp kết quả xuyên suốt tất cả các chỉ tiêu
  const allResults = agendas.map(agenda => {
    return Database.calculateResults(agenda.id, activeSession.id);
  });

  return {
    session: activeSession,
    currentAgenda: currentAgenda,
    results: results,
    allResults: allResults,
    agendas: agendas,
    delegates: delegates,
    voting_status: activeSession.voting_status,
    voting_duration: activeSession.voting_duration || (currentAgenda?.default_duration || 30),
    time_remaining: activeSession.voting_time_remaining,
    configs: Database.getAllConfigs()
  };
}

// Phát thông tin đồng bộ toàn diện tới tất cả clients
function broadcastFullState() {
  const statePayload = getFullState();
  if (statePayload) {
    io.emit('state_update', statePayload);
  }
}

// REST API ROUTES
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', serverTime: new Date().toISOString() });
});

// Tình trạng cơ sở dữ liệu (Cloud TiDB Serverless vs File JSON)
app.get('/api/database-status', (req, res) => {
  res.json(Database.getStorageStatus());
});

// Thử kết nối lại Cloud Database
app.post('/api/database-reconnect', async (req, res) => {
  let connected = false;
  try {
    if (Database.hasMysqlConfig()) {
      connected = await Database.initMysql(3, 1200);
    }
  } catch (e) {}

  if (!connected && process.env.DATABASE_URL && process.env.DATABASE_URL.startsWith('postgres')) {
    connected = await Database.initPg();
  }
  if (!connected && process.env.MONGODB_URI) {
    connected = await Database.initMongo();
  }
  if (connected) resumeOrRecoverVotingTimer();
  broadcastFullState();
  res.json({
    connected,
    status: Database.getStorageStatus()
  });
});

// Cấu hình & kết nối trực tiếp chuỗi Cloud Database từ giao diện Admin
app.post('/api/database-connect', async (req, res) => {
  const { uri } = req.body || {};
  try {
    await Database.connectCustom(uri);
    resumeOrRecoverVotingTimer();
    broadcastFullState();
    res.json({ success: true, status: Database.getStorageStatus() });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message, status: Database.getStorageStatus() });
  }
});

// 1. Sessions
app.get('/api/session/active', (req, res) => {
  const session = Database.getActiveSession();
  res.json(session);
});

app.put('/api/session/active', (req, res) => {
  const activeSession = Database.getActiveSession();
  if (activeSession) {
    const { name, total_delegates, location, date } = req.body || {};
    const updates = {};
    if (name !== undefined) {
      const trimmedName = String(name).trim();
      if (!trimmedName) return res.status(400).json({ error: 'Tên cuộc họp không được để trống' });
      updates.name = trimmedName;
    }
    if (total_delegates !== undefined) {
      const parsedTotal = parseInt(total_delegates, 10);
      if (!Number.isFinite(parsedTotal) || parsedTotal < 1) {
        return res.status(400).json({ error: 'Tổng số đại biểu phải là số nguyên >= 1' });
      }
      updates.total_delegates = parsedTotal;
    }
    if (location !== undefined) updates.location = String(location).trim();
    if (date !== undefined) updates.date = String(date).trim();
    const updated = Database.updateSessionState(activeSession.id, updates);
    broadcastFullState();
    return res.json(updated);
  }
  res.status(404).json({ error: 'Không tìm thấy kỳ họp hoạt động' });
});

app.get('/api/sessions', (req, res) => {
  res.json(Database.getSessions());
});

app.post('/api/sessions', (req, res) => {
  const newSession = Database.createSession(req.body);
  res.json(newSession);
});

app.put('/api/sessions/:id/activate', (req, res) => {
  const session = Database.setActiveSession(req.params.id);
  broadcastFullState();
  res.json(session);
});

// 2. Delegates
app.get('/api/delegates', (req, res) => {
  const session = Database.getActiveSession();
  const delegates = Database.getDelegates(session ? session.id : null);
  res.json(delegates);
});

app.post('/api/delegates', (req, res) => {
  const { name } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Họ và tên đại biểu không được để trống' });
  }
  const session = Database.getActiveSession();
  const delegate = Database.addDelegate({
    ...req.body,
    session_id: session ? session.id : null
  });
  broadcastFullState();
  res.json(delegate);
});

app.put('/api/delegates/:id', (req, res) => {
  const delegate = Database.updateDelegate(req.params.id, req.body || {});
  if (!delegate) return res.status(404).json({ error: 'Không tìm thấy đại biểu' });
  broadcastFullState();
  res.json(delegate);
});

app.post('/api/delegates/:id/toggle-present', (req, res) => {
  const delegate = Database.getDelegateById(req.params.id);
  if (delegate) {
    const targetState = (req.body && req.body.is_present !== undefined)
      ? Boolean(req.body.is_present)
      : !delegate.is_present;
    const updated = Database.updateDelegate(req.params.id, { is_present: targetState });
    broadcastFullState();
    return res.json(updated);
  }
  res.status(404).json({ error: 'Không tìm thấy đại biểu' });
});

// Điểm danh tất cả có mặt
app.post('/api/delegates/checkin-all', (req, res) => {
  const session = Database.getActiveSession();
  const updated = Database.checkinAllDelegates(session ? session.id : null, true);
  broadcastFullState();
  res.json({ success: true, delegates: updated });
});

// Đặt tất cả vắng mặt
app.post('/api/delegates/checkout-all', (req, res) => {
  const session = Database.getActiveSession();
  const updated = Database.checkinAllDelegates(session ? session.id : null, false);
  broadcastFullState();
  res.json({ success: true, delegates: updated });
});

// Đại biểu đăng nhập qua REST API
app.post('/api/delegates/:id/login', (req, res) => {
  const delegate = Database.getDelegateById(req.params.id);
  if (delegate) {
    const updated = Database.updateDelegate(req.params.id, {
      is_online: true,
      is_present: true
    });
    broadcastFullState();
    return res.json({ success: true, delegate: updated });
  }
  res.status(404).json({ error: 'Không tìm thấy đại biểu' });
});

// Heartbeat duy trì trạng thái online qua REST API (KHÔNG ghi đè điểm danh thủ công is_present)
app.post('/api/delegates/:id/heartbeat', (req, res) => {
  const delegate = Database.getDelegateById(req.params.id);
  if (delegate) {
    if (!delegate.is_online) {
      Database.updateDelegate(req.params.id, { is_online: true });
      broadcastFullState();
    }
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'Không tìm thấy đại biểu' });
});

app.delete('/api/delegates/:id', (req, res) => {
  Database.deleteDelegate(req.params.id);
  broadcastFullState();
  res.json({ success: true });
});

// 3. Agendas
app.get('/api/agendas', (req, res) => {
  const session = Database.getActiveSession();
  const agendas = Database.getAgendas(session ? session.id : null);
  res.json(agendas);
});

app.post('/api/agendas', (req, res) => {
  const { title } = req.body || {};
  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: 'Tên chỉ tiêu biểu quyết không được để trống' });
  }
  const session = Database.getActiveSession();
  const agenda = Database.createAgenda({
    ...req.body,
    session_id: session ? session.id : null
  });
  broadcastFullState();
  res.json(agenda);
});

app.post('/api/agendas/reorder', (req, res) => {
  const { orderedIds } = req.body || {};
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return res.status(400).json({ error: 'Danh sách thứ tự chỉ tiêu không hợp lệ' });
  }
  const session = Database.getActiveSession();
  const reordered = Database.reorderAgendas(orderedIds, session ? session.id : null);
  broadcastFullState();
  res.json({ success: true, agendas: reordered });
});

app.put('/api/agendas/:id', (req, res) => {
  const payload = req.body || {};
  if (payload.title !== undefined && !String(payload.title).trim()) {
    return res.status(400).json({ error: 'Tên chỉ tiêu biểu quyết không được để trống' });
  }
  const updated = Database.updateAgenda(req.params.id, payload);
  if (!updated) return res.status(404).json({ error: 'Không tìm thấy chỉ tiêu' });
  const session = Database.getActiveSession();
  if (session && session.active_agenda_id === updated.id && session.voting_status === 'idle' && payload.default_duration !== undefined) {
    Database.updateSessionState(session.id, {
      voting_duration: updated.default_duration,
      voting_time_remaining: updated.default_duration
    });
  }
  broadcastFullState();
  res.json(updated);
});

app.delete('/api/agendas/:id', (req, res) => {
  const session = Database.getActiveSession();
  if (session && session.active_agenda_id === req.params.id) {
    stopVotingTimer();
  }
  Database.deleteAgenda(req.params.id);
  broadcastFullState();
  res.json({ success: true });
});

// 4. Voting Control & Results
app.get('/api/results/:agendaId', (req, res) => {
  const session = Database.getActiveSession();
  const results = Database.calculateResults(req.params.agendaId, session ? session.id : null);
  res.json(results);
});

app.get('/api/all-results', (req, res) => {
  const session = Database.getActiveSession();
  const agendas = Database.getAgendas(session ? session.id : null);
  const all = agendas.map(a => Database.calculateResults(a.id, session ? session.id : null));
  res.json(all);
});

// Lấy toàn bộ trạng thái phiên họp đồng bộ
app.get('/api/full-state', (req, res) => {
  const state = getFullState();
  res.json(state || {});
});

// Cấu hình hệ thống (Lưu trữ vĩnh viễn trên Cloud)
app.get('/api/configs', (req, res) => {
  res.json(Database.getAllConfigs());
});

app.put('/api/configs', (req, res) => {
  const updates = req.body;
  if (typeof updates === 'object' && updates !== null) {
    for (const [k, v] of Object.entries(updates)) {
      Database.setConfig(k, v);
    }
    broadcastFullState();
    return res.json({ success: true, configs: Database.getAllConfigs() });
  }
  res.status(400).json({ error: 'Dữ liệu cấu hình không hợp lệ' });
});

// REST API BỔ TRỢ ĐIỀU HÀNH BIỂU QUYẾT (CHỐNG NGHẼN HOẶC MẤT KẾT NỐI SOCKET)
app.post('/api/voting/start', (req, res) => {
  const { agendaId, duration } = req.body || {};
  const session = Database.getActiveSession();
  if (!session) return res.status(400).json({ error: 'Không tìm thấy phiên họp' });

  const targetAgendaId = agendaId || session.active_agenda_id;
  const targetAgenda = targetAgendaId ? Database.getAgendaById(targetAgendaId) : null;
  if (!targetAgenda) {
    return res.status(400).json({ error: 'Không tìm thấy chỉ tiêu biểu quyết hợp lệ' });
  }
  const defaultDur = parsePositiveInt(targetAgenda.default_duration, 30, 5);
  const votingDuration = Math.min(600, parsePositiveInt(duration, defaultDur, 5));

  Database.updateAgenda(targetAgendaId, { status: 'voting' });

  Database.updateSessionState(session.id, {
    active_agenda_id: targetAgendaId,
    voting_status: 'voting',
    voting_duration: votingDuration,
    voting_time_remaining: votingDuration,
    voting_started_at: new Date().toISOString()
  });

  startVotingTimer(session.id, targetAgendaId, votingDuration);
  broadcastFullState();
  res.json({ success: true, voting_status: 'voting', duration: votingDuration });
});

app.post('/api/voting/lock', (req, res) => {
  stopVotingTimer();
  const session = Database.getActiveSession();
  if (session) {
    Database.updateSessionState(session.id, {
      voting_status: 'locked',
      voting_time_remaining: 0
    });
    if (session.active_agenda_id && Database.getAgendaById(session.active_agenda_id)) {
      Database.updateAgenda(session.active_agenda_id, { status: 'locked' });
    }
    broadcastFullState();
  }
  res.json({ success: true, voting_status: 'locked' });
});

app.post('/api/voting/extend', (req, res) => {
  const { seconds = 15 } = req.body || {};
  const session = Database.getActiveSession();
  if (!session || session.voting_status !== 'voting') {
    return res.status(400).json({ error: 'Biểu quyết chưa mở' });
  }
  const extraSeconds = Math.min(300, parsePositiveInt(seconds, 15, 1));
  if (votingEndsAtMs) {
    votingEndsAtMs += extraSeconds * 1000;
  } else {
    votingEndsAtMs = Date.now() + ((parseInt(session.voting_time_remaining, 10) || 0) + extraSeconds) * 1000;
  }
  const newTime = Math.max(1, Math.ceil((votingEndsAtMs - Date.now()) / 1000));
  const newDuration = Math.max(parseInt(session.voting_duration, 10) || newTime, newTime);
  lastEmittedSecond = newTime;
  Database.updateSessionState(session.id, {
    voting_time_remaining: newTime,
    voting_duration: newDuration
  });
  io.emit('timer_tick', { remaining: newTime });
  broadcastFullState();
  res.json({ success: true, remaining: newTime, duration: newDuration });
});

app.post('/api/voting/publish', (req, res) => {
  const session = Database.getActiveSession();
  if (session) {
    stopVotingTimer();
    Database.updateSessionState(session.id, { voting_status: 'published', voting_time_remaining: 0 });
    if (session.active_agenda_id && Database.getAgendaById(session.active_agenda_id)) {
      Database.updateAgenda(session.active_agenda_id, { status: 'published' });
    }
    broadcastFullState();
  }
  res.json({ success: true, voting_status: 'published' });
});

app.post('/api/voting/reset', (req, res) => {
  const { agendaId } = req.body || {};
  const session = Database.getActiveSession();
  if (session) {
    const targetAgendaId = agendaId || session.active_agenda_id;
    const targetAgenda = targetAgendaId ? Database.getAgendaById(targetAgendaId) : null;
    if (targetAgendaId) {
      Database.resetVotesForAgenda(targetAgendaId);
    }
    if (!targetAgendaId || targetAgendaId === session.active_agenda_id) {
      stopVotingTimer();
      const resetDur = parsePositiveInt(targetAgenda?.default_duration, 30, 5);
      Database.updateSessionState(session.id, {
        voting_status: 'idle',
        voting_duration: resetDur,
        voting_time_remaining: resetDur
      });
    }
    broadcastFullState();
  }
  res.json({ success: true, voting_status: 'idle' });
});

app.post('/api/voting/select-agenda', (req, res) => {
  const { agendaId } = req.body || {};
  const session = Database.getActiveSession();
  const targetAgenda = agendaId ? Database.getAgendaById(agendaId) : null;
  if (!session || !targetAgenda) {
    return res.status(400).json({ error: 'Không tìm thấy chỉ tiêu biểu quyết hợp lệ' });
  }
  stopVotingTimer();
  const agendaDur = parsePositiveInt(targetAgenda.default_duration, 30, 5);
  Database.updateSessionState(session.id, {
    active_agenda_id: agendaId,
    voting_status: 'idle',
    voting_duration: agendaDur,
    voting_time_remaining: agendaDur
  });
  broadcastFullState();
  res.json({ success: true, active_agenda_id: agendaId, duration: agendaDur });
});

// Đại biểu bỏ phiếu qua REST API (dự phòng song song với Socket)
app.post('/api/vote', (req, res) => {
  const { delegateId, agendaId, choice } = req.body || {};
  const session = Database.getActiveSession();
  if (!session || session.voting_status !== 'voting') {
    return res.status(400).json({ error: 'Biểu quyết chưa mở hoặc đã kết thúc!' });
  }

  if (!VALID_VOTE_CHOICES.has(choice)) {
    return res.status(400).json({ error: 'Phương án biểu quyết không hợp lệ!' });
  }

  const delegate = delegateId ? Database.getDelegateById(delegateId) : null;
  if (!delegate) {
    return res.status(404).json({ error: 'Không tìm thấy thông tin đại biểu!' });
  }

  if (!delegate.is_present) {
    return res.status(403).json({ error: 'Đại biểu đang ở trạng thái Vắng mặt nên không thể biểu quyết! Vui lòng liên hệ Thư ký để điểm danh lại.' });
  }

  const targetAgendaId = agendaId || session.active_agenda_id;
  if (!targetAgendaId || !Database.getAgendaById(targetAgendaId)) {
    return res.status(400).json({ error: 'Không xác định được chỉ tiêu cần biểu quyết!' });
  }

  const vote = Database.castVote(targetAgendaId, delegateId, choice);
  console.log(`[Vote REST] Đại biểu ${delegateId} đã chọn ${choice} cho ${targetAgendaId}`);
  broadcastFullState();
  res.json({ success: true, vote });
});

// Reset toàn bộ dữ liệu mẫu (cho việc demo / test)
app.post('/api/reset-all', (req, res) => {
  stopVotingTimer();
  Database.resetToDefault();
  broadcastFullState();
  res.json({ success: true, message: 'Đã khôi phục dữ liệu ban đầu!' });
});

// Tải về bản sao lưu dữ liệu toàn diện (Backup JSON)
app.get('/api/backup', (req, res) => {
  const data = Database.getFullData();
  const filename = `evote-phuoc-tra-backup-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Type', 'application/json');
  res.send(JSON.stringify(data, null, 2));
});

// Phục hồi dữ liệu từ file sao lưu (Restore JSON)
app.post('/api/restore', (req, res) => {
  try {
    stopVotingTimer();
    const backupData = req.body;
    Database.restoreFullData(backupData);
    resumeOrRecoverVotingTimer();
    broadcastFullState();
    res.json({ success: true, message: 'Đã khôi phục dữ liệu thành công!' });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Lỗi khôi phục dữ liệu' });
  }
});

// SIMULATOR: Giả lập toàn bộ đại biểu có mặt bỏ phiếu tự động để test
app.post('/api/simulator/auto-vote', (req, res) => {
  const session = Database.getActiveSession();
  if (!session || !session.active_agenda_id) {
    return res.status(400).json({ error: 'Chưa có chỉ tiêu biểu quyết nào được kích hoạt' });
  }

  const delegates = Database.getDelegates(session.id).filter(d => d.is_present);
  // Mô phỏng: 90% tán thành, 5% không tán thành, 5% không ý kiến
  delegates.forEach((d, idx) => {
    let choice = 'agree';
    if (idx === delegates.length - 1) choice = 'neutral';
    else if (idx === delegates.length - 2) choice = 'disagree';
    Database.castVote(session.active_agenda_id, d.id, choice);
  });

  broadcastFullState();
  res.json({ success: true, simulated_count: delegates.length });
});

// Fallback phục vụ Single Page App (SPA)
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/socket.io')) {
    const indexHtml = path.join(distPath, 'index.html');
    if (fs.existsSync(indexHtml)) {
      return res.sendFile(indexHtml);
    }
  }
  next();
});

// Theo dõi các kết nối socket của từng đại biểu (chống gián đoạn khi reconnect mạng)
const delegateSockets = new Map();

// SOCKET.IO REALTIME ENGINE
io.on('connection', (socket) => {
  console.log(`[Socket] Kết nối mới: ${socket.id}`);

  // Gửi state ngay lập tức cho client vừa kết nối
  const statePayload = getFullState();
  if (statePayload) {
    socket.emit('state_update', statePayload);
  }

  // 1. Đại biểu đăng nhập trên Tablet
  socket.on('delegate_login', ({ delegateId }) => {
    if (!delegateId) return;
    const delegate = Database.getDelegateById(delegateId);
    if (delegate) {
      if (!delegateSockets.has(delegateId)) {
        delegateSockets.set(delegateId, new Set());
      }
      delegateSockets.get(delegateId).add(socket.id);
      socket.delegateId = delegateId;

      Database.updateDelegate(delegateId, {
        is_online: true,
        is_present: true, // Khi đại biểu cầm máy tính bảng đăng nhập, tự động ghi nhận CÓ MẶT
        socket_id: socket.id
      });
      console.log(`[Tablet] Đại biểu ${delegate.name} (${delegate.seat_number}) đã online & điểm danh có mặt.`);
      broadcastFullState();
    }
  });

  // Duy trì heartbeat online liên tục từ Tablet (KHÔNG ghi đè điểm danh thủ công is_present)
  socket.on('delegate_heartbeat', ({ delegateId } = {}) => {
    if (!delegateId) return;
    const delegate = Database.getDelegateById(delegateId);
    if (!delegate) return;
    if (!delegateSockets.has(delegateId)) {
      delegateSockets.set(delegateId, new Set());
    }
    delegateSockets.get(delegateId).add(socket.id);
    socket.delegateId = delegateId;

    if (!delegate.is_online) {
      Database.updateDelegate(delegateId, { is_online: true });
      broadcastFullState();
    }
  });

  // 2. Đại biểu thực hiện Biểu quyết (linh hoạt, tự động nhận đúng chỉ tiêu hiện hành)
  socket.on('submit_vote', ({ delegateId, agendaId, choice } = {}) => {
    const session = Database.getActiveSession();
    if (!session || session.voting_status !== 'voting') {
      return socket.emit('vote_error', { message: 'Biểu quyết chưa mở hoặc đã kết thúc!' });
    }

    if (!VALID_VOTE_CHOICES.has(choice)) {
      return socket.emit('vote_error', { message: 'Phương án biểu quyết không hợp lệ!' });
    }

    const delegate = delegateId ? Database.getDelegateById(delegateId) : null;
    if (!delegate) {
      return socket.emit('vote_error', { message: 'Không tìm thấy thông tin đại biểu!' });
    }

    if (!delegate.is_present) {
      return socket.emit('vote_error', { message: 'Đại biểu đang ở trạng thái Vắng mặt nên không thể biểu quyết! Vui lòng liên hệ Thư ký để điểm danh lại.' });
    }

    const targetAgendaId = agendaId || session.active_agenda_id;
    if (!targetAgendaId || !Database.getAgendaById(targetAgendaId)) {
      return socket.emit('vote_error', { message: 'Chưa có chỉ tiêu nào được mở biểu quyết!' });
    }

    const vote = Database.castVote(targetAgendaId, delegateId, choice);
    socket.emit('vote_success', { vote });
    console.log(`[Vote Socket] Đại biểu ${delegateId} đã chọn ${choice} cho nội dung ${targetAgendaId}`);
    
    // Cập nhật tiến độ realtime cho màn hình LED và admin
    broadcastFullState();
  });

  // 3. Admin: Bắt đầu biểu quyết (Start Voting)
  socket.on('admin_start_voting', ({ agendaId, duration } = {}) => {
    const session = Database.getActiveSession();
    if (!session) return;

    const targetAgendaId = agendaId || session.active_agenda_id;
    const targetAgenda = targetAgendaId ? Database.getAgendaById(targetAgendaId) : null;
    if (!targetAgenda) return;
    const defaultDur = parsePositiveInt(targetAgenda.default_duration, 30, 5);
    const votingDuration = Math.min(600, parsePositiveInt(duration, defaultDur, 5));
    Database.updateAgenda(targetAgendaId, { status: 'voting' });
    Database.updateSessionState(session.id, {
      active_agenda_id: targetAgendaId,
      voting_status: 'voting',
      voting_duration: votingDuration,
      voting_time_remaining: votingDuration,
      voting_started_at: new Date().toISOString()
    });

    console.log(`[Admin] Bắt đầu biểu quyết chỉ tiêu ${targetAgendaId} trong ${votingDuration}s`);
    startVotingTimer(session.id, targetAgendaId, votingDuration);
    broadcastFullState();
  });

  // 4. Admin: Khóa / Dừng biểu quyết thủ công
  socket.on('admin_lock_voting', () => {
    stopVotingTimer();
    const session = Database.getActiveSession();
    if (!session) return;

    Database.updateSessionState(session.id, {
      voting_status: 'locked',
      voting_time_remaining: 0
    });
    if (session.active_agenda_id && Database.getAgendaById(session.active_agenda_id)) {
      Database.updateAgenda(session.active_agenda_id, { status: 'locked' });
    }
    console.log(`[Admin] Đã khóa biểu quyết.`);
    broadcastFullState();
  });

  // 5. Admin: Gia hạn thêm thời gian (+15s)
  socket.on('admin_extend_time', ({ seconds = 15 } = {}) => {
    const session = Database.getActiveSession();
    if (!session || session.voting_status !== 'voting') return;

    const extraSeconds = Math.min(300, parsePositiveInt(seconds, 15, 1));
    if (votingEndsAtMs) {
      votingEndsAtMs += extraSeconds * 1000;
    } else {
      votingEndsAtMs = Date.now() + ((parseInt(session.voting_time_remaining, 10) || 0) + extraSeconds) * 1000;
    }
    const newTime = Math.max(1, Math.ceil((votingEndsAtMs - Date.now()) / 1000));
    const newDuration = Math.max(parseInt(session.voting_duration, 10) || newTime, newTime);
    lastEmittedSecond = newTime;
    Database.updateSessionState(session.id, {
      voting_time_remaining: newTime,
      voting_duration: newDuration
    });
    io.emit('timer_tick', { remaining: newTime });
    broadcastFullState();
  });

  // 6. Admin: Công bố kết quả lên màn hình lớn
  socket.on('admin_publish_results', () => {
    const session = Database.getActiveSession();
    if (!session) return;

    stopVotingTimer();
    Database.updateSessionState(session.id, {
      voting_status: 'published',
      voting_time_remaining: 0
    });
    if (session.active_agenda_id && Database.getAgendaById(session.active_agenda_id)) {
      Database.updateAgenda(session.active_agenda_id, { status: 'published' });
    }
    console.log(`[Admin] Đã công bố kết quả lên màn hình trình chiếu.`);
    broadcastFullState();
  });

  // 7. Admin: Reset biểu quyết lại chỉ tiêu này
  socket.on('admin_reset_agenda', ({ agendaId } = {}) => {
    const session = Database.getActiveSession();
    if (!session) return;

    const targetAgendaId = agendaId || session.active_agenda_id;
    const targetAgenda = targetAgendaId ? Database.getAgendaById(targetAgendaId) : null;
    if (targetAgendaId) {
      Database.resetVotesForAgenda(targetAgendaId);
    }
    if (!targetAgendaId || targetAgendaId === session.active_agenda_id) {
      stopVotingTimer();
      const resetDur = parsePositiveInt(targetAgenda?.default_duration, 30, 5);
      Database.updateSessionState(session.id, {
        voting_status: 'idle',
        voting_duration: resetDur,
        voting_time_remaining: resetDur
      });
    }
    console.log(`[Admin] Đã reset phiếu biểu quyết chỉ tiêu ${targetAgendaId}`);
    broadcastFullState();
  });

  // 8. Admin: Chuyển chỉ tiêu đang chọn
  socket.on('admin_select_agenda', ({ agendaId } = {}) => {
    const session = Database.getActiveSession();
    const targetAgenda = agendaId ? Database.getAgendaById(agendaId) : null;
    if (!session || !targetAgenda) return;

    stopVotingTimer();
    const agendaDur = parsePositiveInt(targetAgenda.default_duration, 30, 5);
    Database.updateSessionState(session.id, {
      active_agenda_id: agendaId,
      voting_status: 'idle',
      voting_duration: agendaDur,
      voting_time_remaining: agendaDur
    });
    broadcastFullState();
  });

  // 9. Admin: Cập nhật thông tin cuộc họp & tổng số đại biểu triệu tập qua Socket
  socket.on('admin_update_session', (sessionData = {}) => {
    const activeSession = Database.getActiveSession();
    if (!activeSession) return;

    const updates = {};
    if (sessionData.name !== undefined) {
      const trimmedName = String(sessionData.name).trim();
      if (trimmedName) updates.name = trimmedName;
    }
    if (sessionData.total_delegates !== undefined) {
      const parsedTotal = parseInt(sessionData.total_delegates, 10);
      if (Number.isFinite(parsedTotal) && parsedTotal >= 1) {
        updates.total_delegates = parsedTotal;
      }
    }
    if (sessionData.location !== undefined) updates.location = String(sessionData.location).trim();
    if (sessionData.date !== undefined) updates.date = String(sessionData.date).trim();

    Database.updateSessionState(activeSession.id, updates);
    console.log(`[Admin Socket] Cập nhật cuộc họp: ${updates.name || activeSession.name}, Tổng ĐB: ${updates.total_delegates || activeSession.total_delegates}`);
    broadcastFullState();
  });

  // 10. Admin: Xóa chỉ tiêu qua Socket
  socket.on('admin_delete_agenda', ({ agendaId } = {}) => {
    if (!agendaId) return;
    const session = Database.getActiveSession();
    if (session && session.active_agenda_id === agendaId) {
      stopVotingTimer();
    }
    Database.deleteAgenda(agendaId);
    console.log(`[Admin Socket] Đã xóa chỉ tiêu ${agendaId}`);
    broadcastFullState();
  });

  // 11. Admin: Thêm chỉ tiêu qua Socket
  socket.on('admin_create_agenda', (agendaData = {}) => {
    if (!agendaData.title || !String(agendaData.title).trim()) return;
    const session = Database.getActiveSession();
    Database.createAgenda({
      ...agendaData,
      session_id: session ? session.id : null
    });
    console.log(`[Admin Socket] Đã thêm chỉ tiêu mới: ${agendaData.title}`);
    broadcastFullState();
  });

  // 11b. Admin: Sửa chỉ tiêu qua Socket
  socket.on('admin_update_agenda', ({ agendaId, updates } = {}) => {
    if (!agendaId || !updates) return;
    if (updates.title !== undefined && !String(updates.title).trim()) return;
    const updated = Database.updateAgenda(agendaId, updates);
    if (updated) {
      const session = Database.getActiveSession();
      if (session && session.active_agenda_id === updated.id && session.voting_status === 'idle' && updates.default_duration !== undefined) {
        Database.updateSessionState(session.id, {
          voting_duration: updated.default_duration,
          voting_time_remaining: updated.default_duration
        });
      }
      console.log(`[Admin Socket] Đã cập nhật chỉ tiêu ${agendaId}`);
      broadcastFullState();
    }
  });

  // 11c. Admin: Sắp xếp thứ tự chỉ tiêu qua Socket
  socket.on('admin_reorder_agendas', ({ orderedIds } = {}) => {
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) return;
    const session = Database.getActiveSession();
    Database.reorderAgendas(orderedIds, session ? session.id : null);
    console.log(`[Admin Socket] Đã sắp xếp lại thứ tự ${orderedIds.length} chỉ tiêu`);
    broadcastFullState();
  });

  // 12. Admin: Xóa đại biểu qua Socket
  socket.on('admin_delete_delegate', ({ delegateId } = {}) => {
    if (!delegateId) return;
    Database.deleteDelegate(delegateId);
    console.log(`[Admin Socket] Đã xóa đại biểu ${delegateId}`);
    broadcastFullState();
  });

  // 13. Admin: Thêm đại biểu qua Socket
  socket.on('admin_create_delegate', (delegateData = {}) => {
    if (!delegateData.name || !String(delegateData.name).trim()) return;
    const session = Database.getActiveSession();
    Database.addDelegate({
      ...delegateData,
      session_id: session ? session.id : null
    });
    console.log(`[Admin Socket] Đã thêm đại biểu mới: ${delegateData.name}`);
    broadcastFullState();
  });

  // 14. Admin: Toggle điểm danh đại biểu qua Socket (chấp nhận trạng thái mong muốn rõ ràng)
  socket.on('admin_toggle_present', ({ delegateId, is_present } = {}) => {
    if (!delegateId) return;
    const delegate = Database.getDelegateById(delegateId);
    if (delegate) {
      const targetState = (is_present !== undefined) ? Boolean(is_present) : !delegate.is_present;
      Database.updateDelegate(delegateId, { is_present: targetState });
      console.log(`[Admin Socket] Đổi điểm danh đại biểu ${delegate.name} (${delegate.seat_number}): ${targetState ? 'Có mặt' : 'Vắng mặt'}`);
      broadcastFullState();
    }
  });

  // Admin: Điểm danh tất cả có mặt
  socket.on('admin_checkin_all', () => {
    const session = Database.getActiveSession();
    Database.checkinAllDelegates(session ? session.id : null, true);
    console.log(`[Admin Socket] Đã điểm danh TẤT CẢ đại biểu CÓ MẶT.`);
    broadcastFullState();
  });

  // Admin: Đặt tất cả vắng mặt
  socket.on('admin_checkout_all', () => {
    const session = Database.getActiveSession();
    Database.checkinAllDelegates(session ? session.id : null, false);
    console.log(`[Admin Socket] Đã đặt TẤT CẢ đại biểu VẮNG MẶT.`);
    broadcastFullState();
  });

  // 15. Admin: Cập nhật cấu hình hệ thống qua Socket
  socket.on('admin_update_config', (configs) => {
    if (typeof configs === 'object' && configs !== null) {
      for (const [k, v] of Object.entries(configs)) {
        Database.setConfig(k, v);
      }
      console.log('[Admin Socket] Đã lưu cấu hình hệ thống lên Cloud');
      broadcastFullState();
    }
  });

  // Xử lý ngắt kết nối (với thời gian chờ 3.5s chống mất kết nối ảo khi tablet xoay màn hình hoặc reload)
  socket.on('disconnect', () => {
    if (socket.delegateId) {
      const delId = socket.delegateId;
      const sockSet = delegateSockets.get(delId);
      if (sockSet) {
        sockSet.delete(socket.id);
      }

      setTimeout(() => {
        const remaining = delegateSockets.get(delId);
        if (!remaining || remaining.size === 0) {
          Database.updateDelegate(delId, { is_online: false, socket_id: null });
          console.log(`[Socket] Đại biểu ${delId} ngắt kết nối.`);
          broadcastFullState();
        }
      }, 3500);
    }
  });
});

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`======================================================`);
  console.log(`  HỆ THỐNG BIỂU QUYẾT ĐIỆN TỬ HĐND PHƯỚC TRÀ`);
  console.log(`  Server đang chạy tại: http://localhost:${PORT}`);
  console.log(`  Chấp nhận kết nối mạng LAN từ máy tính bảng`);
  console.log(`======================================================`);

  // Tự động kết nối Cloud Database (TiDB Cloud MySQL, PostgreSQL Neon/Supabase hoặc MongoDB Atlas)
  try {
    let connected = false;
    if (Database.hasMysqlConfig()) {
      connected = await Database.initMysql(3, 1200);
    }
    if (!connected && process.env.DATABASE_URL && process.env.DATABASE_URL.startsWith('postgres')) {
      connected = await Database.initPg();
    }
    if (!connected && process.env.MONGODB_URI) {
      connected = await Database.initMongo();
    }
    resumeOrRecoverVotingTimer();
    broadcastFullState();
  } catch (e) {
    console.error('Lỗi khởi động cơ sở dữ liệu cloud:', e);
  }
});
