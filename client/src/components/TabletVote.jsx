import React, { useState, useEffect, useRef } from 'react';
import { socket, API_URL } from '../socket';
import {
  CheckCircle2, XCircle, HelpCircle, LogOut, Clock, ShieldCheck, AlertCircle,
  Wifi, WifiOff, Volume2, VolumeX, Users, MapPin, Calendar, FileText,
  Maximize2, Minimize2, Scale
} from 'lucide-react';
import NationalEmblem from './NationalEmblem';
import NationalFlag from './NationalFlag';
import { sounds } from '../utils/sound';

export default function TabletVote({ state, refreshState }) {
  const [selectedDelegateId, setSelectedDelegateId] = useState(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlId = params.get('id') || params.get('db');
      if (urlId) return urlId;
      const hashMatch = window.location.hash.match(/db-\d+/i);
      if (hashMatch) return hashMatch[0].toLowerCase();
    }
    return localStorage.getItem('evote_delegate_id') || '';
  });
  const [myVote, setMyVote] = useState(null);
  const [myVoteTime, setMyVoteTime] = useState(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [showPinModal, setShowPinModal] = useState(false);
  const [candidateDelegate, setCandidateDelegate] = useState(null);
  const [isSocketConnected, setIsSocketConnected] = useState(() => socket.connected);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fontLarge, setFontLarge] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('evote_font_large') === 'true';
    }
    return false;
  });
  const [nowClock, setNowClock] = useState(() => new Date().toLocaleTimeString('vi-VN', { hour12: false }));
  const [soundEnabled, setSoundEnabled] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('evote_sound_enabled') !== 'false';
    }
    return true;
  });
  const prevVotingStatusRef = useRef(state.voting_status);
  const prevVotingKeyRef = useRef('');
  const lastCountdownTickRef = useRef(null);

  const delegates = state.delegates || [];

  // Tự động gán đại biểu theo máy tính bảng cố định qua URL (Ví dụ: ?seat=1 hoặc #seat=ĐB-01)
  useEffect(() => {
    if (!selectedDelegateId && delegates.length > 0 && typeof window !== 'undefined') {
      const searchParams = new URLSearchParams(window.location.search);
      let seatParam = searchParams.get('seat');
      if (!seatParam) {
        const hashMatch = window.location.hash.match(/seat=(\d+|[^\&]+)/i);
        if (hashMatch) seatParam = hashMatch[1];
      }
      if (seatParam) {
        let decodedSeat = seatParam;
        try { decodedSeat = decodeURIComponent(seatParam); } catch (e) {}
        const cleanNum = decodedSeat.replace(/\D/g, '');
        const targetSeat = cleanNum ? `ĐB-${cleanNum.padStart(2, '0')}` : decodedSeat.toUpperCase();
        const matched = delegates.find(d => d.seat_number.toUpperCase() === targetSeat.toUpperCase() || d.seat_number === decodedSeat);
        if (matched) {
          loginAs(matched.id);
        }
      }
    }
  }, [delegates, selectedDelegateId]);

  const currentDelegate = delegates.find(d => d.id === selectedDelegateId);

  // Nếu đại biểu đã lưu trong localStorage không còn tồn tại trong danh sách, xóa khỏi máy để tránh lỗi 404 lặp lại
  useEffect(() => {
    if (selectedDelegateId && delegates.length > 0 && !currentDelegate) {
      localStorage.removeItem('evote_delegate_id');
      setSelectedDelegateId('');
      setMyVote(null);
    }
  }, [delegates, selectedDelegateId, currentDelegate]);
  const currentAgenda = state.currentAgenda;
  const votingStatus = state.voting_status; // 'idle' | 'voting' | 'locked' | 'published'
  const timeRemaining = state.time_remaining;

  // Lấy phiếu đã bầu & thời gian bỏ phiếu của đại biểu trong chỉ tiêu hiện tại nếu có
  useEffect(() => {
    if (state.results && state.results.delegate_status_list && selectedDelegateId) {
      const myStatus = state.results.delegate_status_list.find(d => d.id === selectedDelegateId);
      if (myStatus && myStatus.has_voted) {
        setMyVote(myStatus.choice);
        setMyVoteTime(myStatus.voted_at || null);
      } else {
        setMyVote(null);
        setMyVoteTime(null);
      }
    }
  }, [state.results, selectedDelegateId, currentAgenda?.id]);

  // Đồng hồ thời gian thực, trạng thái kết nối mạng và toàn màn hình
  useEffect(() => {
    const clockTimer = setInterval(() => {
      setNowClock(new Date().toLocaleTimeString('vi-VN', { hour12: false }));
    }, 1000);
    const onConn = () => setIsSocketConnected(true);
    const onDisc = () => setIsSocketConnected(false);
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    socket.on('connect', onConn);
    socket.on('disconnect', onDisc);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      clearInterval(clockTimer);
      socket.off('connect', onConn);
      socket.off('disconnect', onDisc);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
  };

  const toggleFontSize = () => {
    const next = !fontLarge;
    setFontLarge(next);
    localStorage.setItem('evote_font_large', String(next));
  };

  // Đăng ký socket online khi đại biểu hợp lệ & tự động duy trì kết nối khi socket reconnect (KHÔNG ghi đè điểm danh thủ công)
  useEffect(() => {
    if (!currentDelegate) return;

    const handleConnect = () => {
      socket.emit('delegate_heartbeat', { delegateId: currentDelegate.id });
    };

    socket.on('connect', handleConnect);
    if (socket.connected) {
      handleConnect();
    }

    return () => {
      socket.off('connect', handleConnect);
    };
  }, [currentDelegate?.id]);

  // Heartbeat duy trì trạng thái online liên tục từ tablet (mỗi 8 giây)
  useEffect(() => {
    if (!currentDelegate) return;
    const delId = currentDelegate.id;
    const heartbeatTimer = setInterval(() => {
      if (socket.connected) {
        socket.emit('delegate_heartbeat', { delegateId: delId });
      } else {
        fetch(`${API_URL}/api/delegates/${delId}/heartbeat`, { method: 'POST' }).catch(() => {});
      }
    }, 8000);
    return () => clearInterval(heartbeatTimer);
  }, [currentDelegate?.id]);

  // Thăm dò đồng bộ liên tục khi phiên biểu quyết đang diễn ra (đảm bảo không bao giờ trễ)
  useEffect(() => {
    if (votingStatus === 'voting' && refreshState) {
      const timer = setInterval(() => {
        refreshState();
      }, 2500);
      return () => clearInterval(timer);
    }
  }, [votingStatus, refreshState]);

  const globalAudioEnabled = state.configs?.audio_chime !== false;
  const effectiveSoundEnabled = soundEnabled && globalAudioEnabled;

  // Mở khóa âm thanh trên iPad / Android sau lần chạm đầu tiên & đồng bộ trạng thái bật/tắt loa
  useEffect(() => {
    sounds.bindAutoUnlock();
  }, []);

  useEffect(() => {
    sounds.setEnabled(effectiveSoundEnabled);
  }, [effectiveSoundEnabled]);

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    localStorage.setItem('evote_sound_enabled', String(next));
    sounds.setEnabled(next && globalAudioEnabled);
    if (next && globalAudioEnabled) {
      sounds.unlock();
      sounds.playTestChime();
    }
  };

  // Rung máy tính bảng và phát nhạc chuông báo khi mở / khóa biểu quyết
  useEffect(() => {
    const prevStatus = prevVotingStatusRef.current;
    const votingKey = votingStatus === 'voting' ? `${currentAgenda?.id || 'none'}` : '';

    if (votingStatus === 'voting' && votingKey && prevVotingKeyRef.current !== votingKey) {
      prevVotingKeyRef.current = votingKey;
      lastCountdownTickRef.current = null;
      if (currentDelegate?.is_present) {
        if ('vibrate' in navigator) {
          try { navigator.vibrate([200, 100, 200]); } catch (e) {}
        }
        sounds.playStartVoting();
      }
    } else if (votingStatus !== 'voting') {
      prevVotingKeyRef.current = '';
      lastCountdownTickRef.current = null;
      if (prevStatus === 'voting' && votingStatus === 'locked') {
        sounds.playVotingLocked();
      }
    }

    prevVotingStatusRef.current = votingStatus;
  }, [votingStatus, currentAgenda?.id, currentDelegate?.is_present]);

  // Nhạc nền nhẹ nhàng trong suốt thời gian mở biểu quyết (tự tắt khi đại biểu đã bỏ phiếu, bị đánh dấu vắng, tắt tiếng hoặc hết giờ)
  useEffect(() => {
    if (votingStatus !== 'voting' || !currentDelegate?.is_present || myVote || !effectiveSoundEnabled) {
      sounds.stopVotingMusic();
      return;
    }
    // Trì hoãn nhẹ 1.2s để không đè lên chuông mở đầu
    const startDelay = setTimeout(() => {
      sounds.startVotingMusic(0.75);
    }, 1200);
    return () => {
      clearTimeout(startDelay);
      sounds.stopVotingMusic();
    };
  }, [votingStatus, currentDelegate?.is_present, myVote, effectiveSoundEnabled]);

  // Tiếng tíc nhắc 5 giây cuối khi đại biểu có mặt chưa bấm biểu quyết
  useEffect(() => {
    if (
      votingStatus === 'voting' &&
      currentDelegate?.is_present &&
      !myVote &&
      effectiveSoundEnabled &&
      typeof timeRemaining === 'number' &&
      timeRemaining > 0 &&
      timeRemaining <= 5 &&
      lastCountdownTickRef.current !== timeRemaining
    ) {
      lastCountdownTickRef.current = timeRemaining;
      sounds.playCountdownTick(timeRemaining);
    }
  }, [votingStatus, timeRemaining, currentDelegate?.is_present, myVote, effectiveSoundEnabled]);

  // Lắng nghe phản hồi lỗi biểu quyết từ máy chủ
  useEffect(() => {
    const onVoteError = (err) => {
      alert(err.message || 'Lỗi biểu quyết');
    };
    socket.on('vote_error', onVoteError);
    return () => socket.off('vote_error', onVoteError);
  }, []);

  // Xử lý chọn đại biểu
  const handleSelectDelegate = (del) => {
    setCandidateDelegate(del);
    // Nếu có mã pin thì mở hộp thoại nhập PIN
    if (del.pin) {
      setPinInput('');
      setPinError('');
      setShowPinModal(true);
    } else {
      loginAs(del.id);
    }
  };

  const handleVerifyPin = (e) => {
    e.preventDefault();
    if (!candidateDelegate) return;
    if (candidateDelegate.pin === pinInput.trim()) {
      loginAs(candidateDelegate.id);
      setShowPinModal(false);
    } else {
      setPinError('Mã PIN không đúng, vui lòng thử lại (hoặc liên hệ Thư ký)');
    }
  };

  const loginAs = (delId) => {
    setSelectedDelegateId(delId);
    localStorage.setItem('evote_delegate_id', delId);
    if (socket.connected) {
      socket.emit('delegate_login', { delegateId: delId });
    } else {
      fetch(`${API_URL}/api/delegates/${delId}/login`, { method: 'POST' }).catch(() => {});
    }
    if (refreshState) refreshState();
  };

  const handleLogout = () => {
    if (window.confirm('Bạn có chắc chắn muốn đổi đại biểu đăng nhập trên máy tính bảng này?')) {
      localStorage.removeItem('evote_delegate_id');
      setSelectedDelegateId('');
      setMyVote(null);
    }
  };

  // Đại biểu bấm nút biểu quyết (REST chính + Socket dự phòng, hoàn tác nếu server từ chối)
  const handleVote = async (choice) => {
    if (votingStatus !== 'voting') {
      alert('Phiên biểu quyết hiện chưa mở hoặc đã kết thúc!');
      return;
    }
    if (!selectedDelegateId || !currentDelegate) {
      alert('Vui lòng chọn đại biểu trước khi biểu quyết!');
      return;
    }
    if (!currentDelegate.is_present) {
      alert('Quý đại biểu đang ở trạng thái Vắng mặt nên không thể biểu quyết! Vui lòng liên hệ Thư ký để điểm danh lại.');
      return;
    }
    const agendaId = currentAgenda?.id;
    if (!agendaId) {
      alert('Hiện chưa có chỉ tiêu nào được mở biểu quyết!');
      return;
    }

    const previousVote = myVote;
    if ('vibrate' in navigator) {
      try { navigator.vibrate(100); } catch (e) {}
    }
    sounds.playVoteSuccess();

    setMyVote(choice);

    try {
      const res = await fetch(`${API_URL}/api/vote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          delegateId: selectedDelegateId,
          agendaId: agendaId,
          choice: choice
        })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMyVote(previousVote);
        alert(data.error || 'Không thể ghi nhận phiếu biểu quyết!');
        if (refreshState) refreshState();
        return;
      }
    } catch (e) {
      console.warn('Vote REST error, falling back to Socket:', e);
      socket.emit('submit_vote', {
        delegateId: selectedDelegateId,
        agendaId: agendaId,
        choice: choice
      });
    }

    if (refreshState) refreshState();
  };

  // MÀN HÌNH 1: CHƯA ĐĂNG NHẬP (CHỌN ĐẠI BIỂU)
  if (!currentDelegate) {
    // Nhóm đại biểu theo tổ
    const groupedDelegates = delegates.reduce((acc, del) => {
      const grp = del.group_name || 'Khác';
      if (!acc[grp]) acc[grp] = [];
      acc[grp].push(del);
      return acc;
    }, {});

    return (
      <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_#fffdf7_0%,_#f7f1e3_55%,_#ede3cd_100%)] px-4 py-6 md:py-10">
        <div className="max-w-4xl mx-auto">
          <div className="bg-white rounded-3xl shadow-2xl overflow-hidden border border-amber-200/80">
            {/* Header Quốc huy & Tên HĐND chuẩn trang trọng */}
            <div className="bg-gradient-to-b from-[#7f1019] via-[#9b1622] to-[#740c14] text-white p-6 md:p-9 text-center shadow-lg relative border-b-4 border-amber-400">
              <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 via-yellow-300 to-amber-500"></div>
              <div className="flex flex-col items-center justify-center">
                <div className="p-2 rounded-full bg-amber-300/15 ring-2 ring-amber-300/40 mb-3 shadow-lg">
                  <NationalEmblem size={82} />
                </div>
                <div className="flex items-center gap-2 mb-1">
                  <NationalFlag className="w-5 h-3.5 shadow-md ring-1 ring-white/30" />
                  <p className="text-[11px] md:text-xs uppercase tracking-[0.18em] text-yellow-300 font-extrabold">
                    CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
                  </p>
                </div>
                <p className="text-[11px] text-amber-100/90 font-semibold tracking-wider border-b border-amber-300/40 pb-1 mb-2">
                  Độc lập - Tự do - Hạnh phúc
                </p>
                <h1 className="text-xl md:text-3xl font-black uppercase tracking-wide drop-shadow">
                  HỘI ĐỒNG NHÂN DÂN XÃ PHƯỚC TRÀ
                </h1>
                <p className="text-amber-200 text-xs md:text-sm mt-1.5 font-medium max-w-2xl">
                  {state.session?.name || 'Kỳ họp HĐND Khóa XII • Hệ thống Biểu quyết Điện tử Đại biểu'}
                </p>
              </div>
            </div>

            <div className="p-5 md:p-8">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6 pb-4 border-b border-slate-200">
                <div>
                  <h2 className="text-lg md:text-xl font-extrabold text-slate-900">
                    Chọn Đại biểu sử dụng thiết bị này
                  </h2>
                  <p className="text-xs md:text-sm text-slate-500 mt-0.5">
                    Chạm vào họ và tên của Quý đại biểu để vào phiên biểu quyết
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs bg-emerald-50 text-emerald-800 px-3.5 py-1.5 rounded-full border border-emerald-200 w-fit shadow-sm">
                  <Wifi className="w-4 h-4 text-emerald-600 animate-pulse" />
                  <span className="font-bold">Hệ thống sẵn sàng</span>
                </div>
              </div>

              <div className="space-y-6">
                {Object.entries(groupedDelegates).map(([groupName, groupDels]) => (
                  <div key={groupName} className="space-y-3">
                    <div className="flex items-center justify-between bg-gradient-to-r from-[#fef6f6] to-transparent px-3.5 py-2 rounded-xl border-l-4 border-[#9b1622]">
                      <h3 className="text-xs md:text-sm font-extrabold uppercase text-[#8a121c] tracking-wider">
                        {groupName}
                      </h3>
                      <span className="text-[11px] font-bold text-[#8a121c]/80 bg-red-100/70 px-2.5 py-0.5 rounded-full">
                        {groupDels.length} ĐB
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                      {groupDels.map((del) => (
                        <button
                          key={del.id}
                          type="button"
                          onClick={() => handleSelectDelegate(del)}
                          className="group flex items-center p-3.5 bg-white hover:bg-[#fef8f6] rounded-2xl border border-slate-200 hover:border-[#b91c1c]/60 transition-colors text-left shadow-sm hover:shadow-md"
                        >
                          <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-[#9b1622] to-[#740c14] text-amber-200 font-black flex items-center justify-center shrink-0 mr-3 shadow-sm text-xs border border-amber-400/40">
                            {del.seat_number}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="font-extrabold text-slate-900 text-sm truncate group-hover:text-[#8a121c] transition-colors">
                              {del.name}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate font-medium mt-0.5">
                              {del.title}
                            </p>
                          </div>
                          {del.is_online && (
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-emerald-200 shrink-0 ml-2" title="Đang kết nối"></span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <p className="text-center text-[11px] text-slate-500 mt-4 font-medium">
            Hội đồng nhân dân xã Phước Trà • Hệ thống biểu quyết điện tử chính thức
          </p>
        </div>

        {/* Modal Nhập PIN */}
        {showPinModal && candidateDelegate && (
          <div className="fixed inset-0 bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <div className="bg-white rounded-3xl max-w-sm w-full overflow-hidden shadow-2xl border border-amber-200/80">
              <div className="bg-gradient-to-r from-[#7f1019] to-[#9b1622] text-white px-6 py-5 text-center border-b-2 border-amber-400">
                <div className="w-12 h-12 bg-amber-300/20 text-amber-200 rounded-2xl flex items-center justify-center mx-auto mb-2 ring-1 ring-amber-300/40">
                  <ShieldCheck className="w-7 h-7" />
                </div>
                <h3 className="text-base font-extrabold uppercase tracking-wide">Xác thực Đại biểu</h3>
                <p className="text-lg text-yellow-300 font-black mt-1">{candidateDelegate.name}</p>
                <p className="text-xs text-amber-100/90 mt-0.5">{candidateDelegate.seat_number} • {candidateDelegate.title}</p>
              </div>

              <form onSubmit={handleVerifyPin} className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-2 text-center">
                    Nhập mã PIN cá nhân (Mặc định: {candidateDelegate.pin}):
                  </label>
                  <input
                    type="password"
                    maxLength={6}
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    placeholder="••••"
                    autoFocus
                    className="w-full text-center text-3xl tracking-[0.3em] font-mono py-3 px-4 border-2 border-slate-300 rounded-2xl focus:ring-4 focus:ring-red-100 focus:border-[#9b1622] outline-none transition"
                  />
                  {pinError && <p className="text-xs text-rose-600 mt-2 text-center font-semibold">{pinError}</p>}
                </div>

                <div className="flex gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowPinModal(false)}
                    className="flex-1 py-3 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-sm transition"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-3 px-4 bg-gradient-to-r from-[#8a121c] to-[#b91c1c] hover:from-[#740c14] hover:to-[#9b1622] text-white font-bold rounded-xl text-sm transition shadow-md"
                  >
                    Xác nhận
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // MÀN HÌNH 2: ĐÃ ĐĂNG NHẬP TRÊN TABLET (BỐ CỤC 2 CỘT TRANG TRỌNG, ĐẦY ĐỦ THÔNG TIN KỲ HỌP)
  const session = state.session;
  const agendas = state.agendas || [];
  const allResults = state.allResults || [];
  const totalDelegates = Math.max(session?.total_delegates || 0, delegates.length) || 17;
  const presentCount = delegates.filter(d => d.is_present).length;
  const absentCount = Math.max(0, totalDelegates - presentCount);
  const totalVoted = state.results?.total_voted || 0;
  const voteProgressPct = presentCount > 0 ? Math.min(100, Math.round((totalVoted / presentCount) * 100)) : 0;
  const publishedCount = agendas.filter(a => a.status === 'published').length;
  const passedCount = allResults.filter(r => r.agenda?.status === 'published' && r.is_passed).length;

  const getPassThresholdInfo = (ratio, total) => {
    const r = parseFloat(ratio) || 0.5;
    if (r >= 0.66 && r <= 0.67) {
      const minVotes = Math.ceil((total * 2) / 3);
      return { short: '≥ 2/3', full: `≥ 2/3 tổng số ĐB (tối thiểu ${minVotes}/${total} tán thành)` };
    }
    const minVotes = Math.floor(total * r) + 1;
    const pct = Math.round(r * 100);
    return { short: `> ${pct}%`, full: `> ${pct}% tổng số ĐB (tối thiểu ${minVotes}/${total} tán thành)` };
  };

  const formatVoteTime = (iso) => {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('vi-VN', { hour12: false });
    } catch (e) {
      return '';
    }
  };

  const totalVoteDuration = Math.max(
    1,
    parseInt(state.voting_duration || currentAgenda?.default_duration, 10) || 30
  );
  const safeRemaining = Math.max(0, parseInt(timeRemaining, 10) || 0);
  const isUrgentTime = votingStatus === 'voting' && safeRemaining <= 10;
  const isCriticalTime = votingStatus === 'voting' && safeRemaining <= 5;
  const countdownPercent = votingStatus === 'voting'
    ? Math.min(100, Math.max(0, (safeRemaining / totalVoteDuration) * 100))
    : 0;
  const currentThreshold = getPassThresholdInfo(currentAgenda?.required_ratio, totalDelegates);
  const formattedVoteTime = formatVoteTime(myVoteTime);

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_#fffdf7_0%,_#f7f1e3_55%,_#ede3cd_100%)] flex flex-col justify-between pb-5">
      {/* Thanh Header Trang Trọng Đồng Bộ Màn Hình LED */}
      <header className="bg-gradient-to-r from-[#740c14] via-[#92141e] to-[#740c14] text-white border-b-2 border-amber-400 shadow-lg sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 md:px-6 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-1 rounded-full bg-amber-300/15 ring-1 ring-amber-300/40 shrink-0">
              <NationalEmblem size={42} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-black text-white text-base md:text-lg truncate tracking-wide">
                  {currentDelegate.name}
                </span>
                <span className="text-[11px] font-black text-amber-200 bg-black/25 border border-amber-300/40 px-2 py-0.5 rounded-md font-mono shrink-0">
                  {currentDelegate.seat_number}
                </span>
                <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border shrink-0 ${
                  currentDelegate.is_present
                    ? 'bg-emerald-500/20 text-emerald-200 border-emerald-300/50'
                    : 'bg-rose-500/30 text-rose-100 border-rose-300/60'
                }`}>
                  {currentDelegate.is_present ? '✓ Có mặt' : '✗ Vắng mặt'}
                </span>
              </div>
              <p className="text-[11px] text-amber-100/85 font-medium truncate mt-0.5">
                {currentDelegate.title} • {currentDelegate.group_name}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
            {/* Đồng hồ thực & trạng thái mạng */}
            <div className="hidden lg:flex items-center gap-2 bg-black/20 border border-white/15 rounded-xl px-3 py-1.5 text-[11px] font-mono text-amber-100">
              <Clock className="w-3.5 h-3.5 text-amber-300" />
              <span className="tabular-nums font-bold">{nowClock}</span>
            </div>

            <div
              className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border ${
                isSocketConnected
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-300/40'
                  : 'bg-rose-500/30 text-rose-100 border-rose-300/50 animate-pulse'
              }`}
              title={isSocketConnected ? 'Đã kết nối thời gian thực tới máy chủ' : 'Đang kết nối lại...'}
            >
              {isSocketConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">{isSocketConnected ? 'Trực tuyến' : 'Mất mạng'}</span>
            </div>

            <button
              type="button"
              onClick={toggleFontSize}
              title={fontLarge ? 'Đang bật cỡ chữ lớn (nhấn để về bình thường)' : 'Phóng to cỡ chữ nội dung'}
              className={`text-[11px] font-black px-2.5 py-2 rounded-xl transition border ${
                fontLarge
                  ? 'bg-amber-300 text-[#6b0d14] border-amber-200'
                  : 'text-amber-100 bg-black/25 hover:bg-black/40 border-white/20'
              }`}
            >
              {fontLarge ? 'A+' : 'A-'}
            </button>

            <button
              type="button"
              onClick={handleToggleSound}
              title={effectiveSoundEnabled ? 'Âm báo đang bật (nhấn để tắt)' : (globalAudioEnabled ? 'Âm báo đang tắt (nhấn để bật & thử chuông)' : 'Thư ký đã tắt âm báo toàn hội trường')}
              className={`flex items-center gap-1.5 text-xs px-2.5 md:px-3 py-2 rounded-xl transition border font-bold ${
                effectiveSoundEnabled
                  ? 'text-amber-100 bg-emerald-600/40 hover:bg-emerald-600/60 border-emerald-300/50'
                  : 'text-amber-100/70 bg-black/25 hover:bg-black/40 border-white/20'
              }`}
            >
              {effectiveSoundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">{effectiveSoundEnabled ? 'Âm báo' : 'Tắt tiếng'}</span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              title="Toàn màn hình"
              className="hidden sm:flex p-2 text-amber-100 hover:text-white bg-black/25 hover:bg-black/40 rounded-xl transition border border-white/20"
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>

            <button
              onClick={handleLogout}
              title="Đổi đại biểu sử dụng máy này"
              className="flex items-center gap-1.5 text-xs text-amber-100 hover:text-white bg-black/25 hover:bg-black/40 px-2.5 md:px-3 py-2 rounded-xl transition border border-white/20 font-semibold"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Đổi ĐB</span>
            </button>
          </div>
        </div>
      </header>

      {/* Nội dung chính: Bố cục 2 cột tận dụng tối đa màn hình tablet ngang / laptop */}
      <main className="max-w-7xl mx-auto px-4 md:px-6 py-5 md:py-6 w-full flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* CỘT TRÁI (8/12): TRỌNG TÂM CHỈ TIÊU & 3 NÚT BIỂU QUYẾT */}
        <section className="lg:col-span-8 flex flex-col gap-5">
          {/* NỘI DUNG CHỈ TIÊU BIỂU QUYẾT */}
          {currentAgenda ? (
            <div className="bg-white rounded-3xl shadow-xl border border-amber-200/80 overflow-hidden">
              <div className="bg-gradient-to-r from-[#8b111a] via-[#a61922] to-[#8b111a] text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 border-b-2 border-amber-400">
                <div className="flex items-center gap-2.5">
                  <span className="font-black text-xs uppercase tracking-wider text-[#6b0d14] bg-gradient-to-r from-amber-200 via-yellow-300 to-amber-200 px-3.5 py-1 rounded-full shadow-sm">
                    Chỉ tiêu số {String(currentAgenda.order_num || 1).padStart(2, '0')}
                  </span>
                  <span className="font-bold text-xs text-amber-100 tracking-wide font-mono">
                    {currentAgenda.code}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-100 bg-black/25 border border-amber-300/35 px-3 py-1 rounded-full">
                  <Scale className="w-3.5 h-3.5 text-amber-300" />
                  <span>{currentThreshold.full}</span>
                </span>
              </div>

              {/* Thanh đếm ngược mảnh chạy ngang ngay dưới header thẻ */}
              <div className="w-full h-1.5 bg-slate-100 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    votingStatus !== 'voting'
                      ? 'bg-transparent'
                      : isCriticalTime
                      ? 'bg-red-600'
                      : isUrgentTime
                      ? 'bg-amber-500'
                      : 'bg-gradient-to-r from-emerald-500 to-amber-400'
                  }`}
                  style={{ width: `${countdownPercent}%` }}
                ></div>
              </div>

              <div className="p-5 md:p-7">
                <h2 className={`${fontLarge ? 'text-2xl md:text-3xl' : 'text-lg md:text-2xl'} font-black text-[#6b0d14] leading-snug mb-3 transition-all`}>
                  {currentAgenda.title}
                </h2>
                {currentAgenda.description && (
                  <p className={`${fontLarge ? 'text-base md:text-lg' : 'text-sm'} text-slate-700 bg-[#fcf9f2] p-3.5 rounded-2xl border border-amber-200/70 leading-relaxed transition-all`}>
                    {currentAgenda.description}
                  </p>
                )}

                {/* KHỐI TRẠNG THÁI BIỂU QUYẾT */}
                <div className="mt-5 pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  {votingStatus === 'voting' && (
                    <div className="flex flex-wrap items-center gap-2.5">
                      <div className="flex items-center gap-2 bg-red-50 text-[#8a121c] px-3.5 py-1.5 rounded-xl font-black text-xs md:text-sm border border-red-200">
                        <span className="w-2.5 h-2.5 bg-red-600 rounded-full animate-ping"></span>
                        <span className="uppercase tracking-wide">Đang mở biểu quyết</span>
                      </div>
                      <div className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl font-mono font-black text-base tabular-nums border ${
                        isCriticalTime
                          ? 'bg-red-600 text-white border-red-700 animate-pulse'
                          : isUrgentTime
                          ? 'bg-amber-100 text-amber-900 border-amber-400'
                          : 'bg-[#fcf5e3] text-[#8b111a] border-amber-300'
                      }`}>
                        <Clock className="w-4 h-4 shrink-0" />
                        <span>{safeRemaining}s</span>
                        <span className="text-[11px] font-sans font-medium opacity-75">/ {totalVoteDuration}s</span>
                      </div>
                    </div>
                  )}

                  {votingStatus === 'idle' && (
                    <div className="flex items-center gap-2 text-slate-600 bg-slate-100 px-3.5 py-1.5 rounded-xl text-xs font-bold border border-slate-200">
                      <Clock className="w-4 h-4 text-[#9b1622]" />
                      <span>Chờ Chủ tọa phát lệnh biểu quyết • Thời lượng: {currentAgenda.default_duration || 30}s</span>
                    </div>
                  )}

                  {votingStatus === 'locked' && (
                    <div className="flex items-center gap-2 text-amber-800 bg-amber-50 px-3.5 py-1.5 rounded-xl text-xs font-bold border border-amber-300">
                      <AlertCircle className="w-4 h-4 text-amber-600" />
                      <span>ĐÃ KHÓA BIỂU QUYẾT (Đang tổng hợp kết quả)</span>
                    </div>
                  )}

                  {votingStatus === 'published' && (
                    <div className="flex items-center gap-2 text-emerald-800 bg-emerald-50 px-3.5 py-1.5 rounded-xl text-xs font-bold border border-emerald-300">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>KẾT QUẢ ĐÃ ĐƯỢC CÔNG BỐ TRÊN MÀN HÌNH</span>
                    </div>
                  )}

                  {/* Hiển thị phiếu đã chọn hiện tại (giữ cố định chiều cao để không nhảy giao diện) */}
                  <div className={`text-xs font-bold text-slate-600 min-h-[20px] transition-opacity duration-200 ${myVote ? 'opacity-100' : 'opacity-0 select-none pointer-events-none'}`}>
                    Phiếu của bạn:{' '}
                    <span className={
                      myVote === 'agree' ? 'text-emerald-700 font-black uppercase' :
                      myVote === 'disagree' ? 'text-rose-700 font-black uppercase' :
                      'text-amber-700 font-black uppercase'
                    }>
                      {myVote === 'agree' ? 'Tán thành' : myVote === 'disagree' ? 'Không tán thành' : myVote === 'neutral' ? 'Không có ý kiến' : '—'}
                    </span>
                    {formattedVoteTime && (
                      <span className="text-[11px] font-mono font-semibold text-slate-400 ml-1.5">
                        ({formattedVoteTime})
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-3xl p-8 text-center shadow-lg border border-amber-200/80">
              <NationalEmblem size={72} className="mx-auto mb-3" />
              <h3 className="text-lg font-extrabold text-slate-800 uppercase">
                {agendas.length === 0
                  ? "Chưa có chỉ tiêu biểu quyết nào"
                  : "Chờ phiên biểu quyết tiếp theo"}
              </h3>
              <p className="text-sm text-slate-500 mt-1.5 max-w-md mx-auto">
                {agendas.length === 0
                  ? "Kỳ họp hiện chưa có danh mục biểu quyết. Quý đại biểu vui lòng chờ Thư ký cập nhật nội dung."
                  : "Chủ tọa chưa mở biểu quyết. Khi có hiệu lệnh, các nút bấm sẽ tự động xuất hiện trên màn hình."}
              </p>
            </div>
          )}

          {/* 3 NÚT BIỂU QUYẾT KHỔNG LỒ — TRANG TRỌNG, CỐ ĐỊNH KÍCH THƯỚC, KHÔNG NHẢY UI */}
          {votingStatus === 'voting' ? (
            !currentDelegate.is_present ? (
              <div className="bg-rose-50 border-2 border-rose-300 rounded-3xl p-8 text-center shadow-md space-y-3">
                <div className="w-16 h-16 bg-rose-100 text-rose-700 rounded-2xl flex items-center justify-center mx-auto ring-4 ring-rose-100">
                  <AlertCircle className="w-9 h-9" />
                </div>
                <h3 className="text-lg font-black text-rose-900 uppercase tracking-wide">
                  Đại biểu đang được đánh dấu Vắng mặt
                </h3>
                <p className="text-sm text-rose-800 max-w-md mx-auto leading-relaxed">
                  Hệ thống tạm khóa quyền biểu quyết khi Quý đại biểu ở trạng thái <b>Vắng mặt</b>. Vui lòng liên hệ Thư ký kỳ họp để điểm danh <b>Có mặt</b> lại trước khi tham gia biểu quyết.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-center text-xs font-extrabold uppercase tracking-[0.14em] text-slate-600">
                  Chạm vào 1 trong 3 phương án dưới đây để biểu quyết
                </p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
                  {/* Nút TÁN THÀNH */}
                  <button
                    type="button"
                    onClick={() => handleVote('agree')}
                    className={`flex flex-col items-center justify-center p-5 rounded-3xl transition-colors duration-150 shadow-lg border-4 h-[212px] w-full ${
                      myVote === 'agree'
                        ? 'bg-gradient-to-b from-emerald-600 to-emerald-800 text-white border-amber-300 ring-4 ring-emerald-300/70'
                        : 'bg-gradient-to-b from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 text-white border-white/20'
                    }`}
                  >
                    <CheckCircle2 className="w-12 h-12 mb-2.5 stroke-[2.2] shrink-0" />
                    <span className="text-xl md:text-2xl font-black uppercase tracking-wide leading-tight">
                      TÁN THÀNH
                    </span>
                    <span className="text-xs text-emerald-100 font-medium mt-1">
                      (Đồng ý thông qua)
                    </span>
                    <span className={`mt-3 h-7 inline-flex items-center text-xs bg-white text-emerald-800 font-extrabold px-3 rounded-full shadow transition-opacity duration-150 whitespace-nowrap ${
                      myVote === 'agree' ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}>
                      ✓ Đã chọn phương án này
                    </span>
                  </button>

                  {/* Nút KHÔNG TÁN THÀNH */}
                  <button
                    type="button"
                    onClick={() => handleVote('disagree')}
                    className={`flex flex-col items-center justify-center p-5 rounded-3xl transition-colors duration-150 shadow-lg border-4 h-[212px] w-full ${
                      myVote === 'disagree'
                        ? 'bg-gradient-to-b from-rose-600 to-rose-800 text-white border-amber-300 ring-4 ring-rose-300/70'
                        : 'bg-gradient-to-b from-rose-500 to-rose-600 hover:from-rose-600 hover:to-rose-700 text-white border-white/20'
                    }`}
                  >
                    <XCircle className="w-12 h-12 mb-2.5 stroke-[2.2] shrink-0" />
                    <span className="text-xl md:text-2xl font-black uppercase tracking-wide leading-tight">
                      KHÔNG TÁN THÀNH
                    </span>
                    <span className="text-xs text-rose-100 font-medium mt-1">
                      (Không đồng ý)
                    </span>
                    <span className={`mt-3 h-7 inline-flex items-center text-xs bg-white text-rose-800 font-extrabold px-3 rounded-full shadow transition-opacity duration-150 whitespace-nowrap ${
                      myVote === 'disagree' ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}>
                      ✓ Đã chọn phương án này
                    </span>
                  </button>

                  {/* Nút KHÔNG CÓ Ý KIẾN */}
                  <button
                    type="button"
                    onClick={() => handleVote('neutral')}
                    className={`flex flex-col items-center justify-center p-5 rounded-3xl transition-colors duration-150 shadow-lg border-4 h-[212px] w-full ${
                      myVote === 'neutral'
                        ? 'bg-gradient-to-b from-amber-500 to-amber-600 text-white border-yellow-200 ring-4 ring-amber-300/80'
                        : 'bg-gradient-to-b from-amber-400 to-amber-500 hover:from-amber-500 hover:to-amber-600 text-slate-900 border-white/30'
                    }`}
                  >
                    <HelpCircle className="w-12 h-12 mb-2.5 stroke-[2.2] shrink-0" />
                    <span className="text-xl md:text-2xl font-black uppercase tracking-wide leading-tight">
                      KHÔNG Ý KIẾN
                    </span>
                    <span className="text-xs font-medium mt-1">
                      (Chưa có ý kiến)
                    </span>
                    <span className={`mt-3 h-7 inline-flex items-center text-xs bg-white text-amber-800 font-extrabold px-3 rounded-full shadow transition-opacity duration-150 whitespace-nowrap ${
                      myVote === 'neutral' ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}>
                      ✓ Đã chọn phương án này
                    </span>
                  </button>
                </div>

                {/* Giữ cố định khung thông báo xác nhận để click không làm nhảy 3 nút lên/xuống */}
                <div className="min-h-[56px] flex items-center justify-center">
                  <div className={`w-full bg-emerald-50 border border-emerald-300 rounded-2xl p-3 text-center text-xs text-emerald-900 font-semibold shadow-sm transition-opacity duration-200 ${
                    myVote ? 'opacity-100' : 'opacity-0 pointer-events-none select-none'
                  }`}>
                    ✓ Đã ghi nhận phiếu biểu quyết thành công{formattedVoteTime ? ` lúc ${formattedVoteTime}` : ''}! Quý đại biểu có thể thay đổi lựa chọn trước khi hết thời gian đếm ngược.
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="bg-white rounded-3xl p-6 md:p-8 border border-amber-200/80 text-center shadow-lg">
              {votingStatus === 'idle' && (
                <div className="py-4 space-y-2.5">
                  <div className="w-14 h-14 bg-[#fcf5e3] text-[#a61922] border border-amber-300 rounded-2xl flex items-center justify-center mx-auto">
                    <Clock className="w-8 h-8" />
                  </div>
                  <h4 className="font-extrabold text-[#6b0d14] text-base md:text-lg uppercase tracking-wide">
                    Hệ thống đang sẵn sàng
                  </h4>
                  <p className="text-xs md:text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
                    Khi Chủ tọa phát lệnh mở biểu quyết, 3 nút chọn sẽ tự động xuất hiện cùng nhạc chuông báo trên màn hình máy tính bảng.
                  </p>
                  <div className="pt-2 flex flex-wrap items-center justify-center gap-2 text-[11px] font-bold">
                    <span className="bg-[#fcf9f2] border border-amber-200 text-slate-700 px-3 py-1 rounded-full">
                      Đã biểu quyết xong: <b className="text-emerald-700">{publishedCount}/{agendas.length}</b> chỉ tiêu
                    </span>
                    <span className="bg-[#fcf9f2] border border-amber-200 text-slate-700 px-3 py-1 rounded-full">
                      Đã thông qua: <b className="text-[#8b111a]">{passedCount}</b> Nghị quyết
                    </span>
                  </div>
                </div>
              )}

              {votingStatus === 'locked' && (
                <div className="py-4 space-y-2">
                  <div className="w-14 h-14 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-2xl flex items-center justify-center mx-auto">
                    <ShieldCheck className="w-8 h-8" />
                  </div>
                  <h4 className="font-extrabold text-slate-900 text-base uppercase tracking-wide">Thời gian biểu quyết đã kết thúc</h4>
                  <p className="text-xs md:text-sm text-slate-500">
                    Hệ thống đã khóa tiếp nhận phiếu và đang tổng hợp kết quả để công bố trên màn hình hội trường.
                  </p>
                  {myVote && (
                    <p className="mt-3 text-sm font-bold text-slate-700 bg-[#fcf9f2] inline-block px-5 py-2.5 rounded-xl border border-amber-200">
                      Phiếu biểu quyết của Quý đại biểu:{' '}
                      <span className={
                        myVote === 'agree' ? 'text-emerald-700 font-black uppercase' :
                        myVote === 'disagree' ? 'text-rose-700 font-black uppercase' :
                        'text-amber-700 font-black uppercase'
                      }>
                        {myVote === 'agree' ? 'Tán thành' : myVote === 'disagree' ? 'Không tán thành' : 'Không có ý kiến'}
                      </span>
                    </p>
                  )}
                </div>
              )}

              {votingStatus === 'published' && state.results && (
                <div className="py-2 space-y-4">
                  <div>
                    <h4 className="font-black text-slate-900 text-base md:text-lg uppercase tracking-wide">
                      Kết quả biểu quyết
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      % tính trên số ĐB có mặt • Kết luận thông qua căn cứ tổng số ĐB triệu tập
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-3 max-w-md mx-auto text-center">
                    <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3">
                      <p className="text-[11px] font-extrabold text-emerald-800 uppercase">Tán thành</p>
                      <p className="text-2xl font-black text-emerald-700 font-mono tabular-nums my-0.5">{state.results.agree_count}</p>
                      <p className="text-[11px] font-semibold text-emerald-700">{state.results.agree_percent_present}%</p>
                    </div>
                    <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3">
                      <p className="text-[11px] font-extrabold text-rose-800 uppercase">K. Tán thành</p>
                      <p className="text-2xl font-black text-rose-700 font-mono tabular-nums my-0.5">{state.results.disagree_count}</p>
                      <p className="text-[11px] font-semibold text-rose-700">{state.results.disagree_percent_present}%</p>
                    </div>
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3">
                      <p className="text-[11px] font-extrabold text-amber-800 uppercase">K. Ý kiến</p>
                      <p className="text-2xl font-black text-amber-700 font-mono tabular-nums my-0.5">{state.results.neutral_count}</p>
                      <p className="text-[11px] font-semibold text-amber-700">{state.results.neutral_percent_present}%</p>
                    </div>
                  </div>

                  <div>
                    <span className={`inline-block px-5 py-2 rounded-full text-xs md:text-sm font-black uppercase tracking-wider shadow-sm border-2 ${
                      state.results.is_passed
                        ? 'bg-gradient-to-r from-emerald-600 to-green-700 text-white border-amber-300'
                        : 'bg-gradient-to-r from-rose-700 to-red-800 text-white border-rose-300'
                    }`}>
                      {state.results.is_passed ? '★ NGHỊ QUYẾT ĐÃ ĐƯỢC THÔNG QUA ★' : 'CHƯA ĐỦ ĐIỀU KIỆN THÔNG QUA'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* CỘT PHẢI (4/12): THÔNG TIN KỲ HỌP, SĨ SỐ & CHƯƠNG TRÌNH / LỊCH SỬ PHIẾU CỦA TÔI */}
        <aside className="lg:col-span-4 space-y-4">
          {/* Card 1: Thông tin kỳ họp & Sĩ số */}
          <div className="bg-white rounded-3xl shadow-md border border-amber-200/80 overflow-hidden">
            <div className="bg-[#fcf5e3] border-b border-amber-200/80 px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#8b111a] font-black text-xs uppercase tracking-wider">
                <Users className="w-4 h-4 text-[#a61922]" />
                <span>Thông tin kỳ họp</span>
              </div>
              {session?.session_code && (
                <span className="text-[10px] font-mono font-bold text-[#8b111a] bg-white border border-amber-300 px-2 py-0.5 rounded-full">
                  {session.session_code}
                </span>
              )}
            </div>

            <div className="p-4 space-y-3">
              <h3 className="text-xs md:text-sm font-extrabold text-slate-900 leading-snug">
                {session?.name || 'Kỳ họp HĐND xã Phước Trà'}
              </h3>

              <div className="space-y-1.5 text-[11px] text-slate-600 font-medium">
                <p className="flex items-start gap-2">
                  <MapPin className="w-3.5 h-3.5 text-[#a61922] shrink-0 mt-0.5" />
                  <span>{session?.location || 'Hội trường UBND xã Phước Trà'}</span>
                </p>
                <p className="flex items-center gap-2">
                  <Calendar className="w-3.5 h-3.5 text-[#a61922] shrink-0" />
                  <span>Ngày họp: <b className="text-slate-800">{session?.date || new Date().toLocaleDateString('vi-VN')}</b></span>
                </p>
              </div>

              {/* 3 ô sĩ số */}
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-center">
                <div className="bg-[#fcf9f2] border border-amber-200 rounded-xl py-2 px-1">
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Triệu tập</p>
                  <p className="text-lg font-black font-mono text-[#8b111a] tabular-nums">{totalDelegates}</p>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl py-2 px-1">
                  <p className="text-[10px] font-bold text-emerald-700 uppercase">Có mặt</p>
                  <p className="text-lg font-black font-mono text-emerald-700 tabular-nums">{presentCount}</p>
                </div>
                <div className="bg-rose-50 border border-rose-200 rounded-xl py-2 px-1">
                  <p className="text-[10px] font-bold text-rose-700 uppercase">Vắng mặt</p>
                  <p className="text-lg font-black font-mono text-rose-700 tabular-nums">{absentCount}</p>
                </div>
              </div>

              {/* Tiến độ bấm phiếu realtime khi đang mở biểu quyết */}
              {votingStatus === 'voting' && (
                <div className="pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between text-[11px] font-bold mb-1">
                    <span className="text-slate-600">Tiến độ hội trường</span>
                    <span className="font-mono text-emerald-700">{totalVoted}/{presentCount} ĐB ({voteProgressPct}%)</span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                    <div
                      className="h-full bg-gradient-to-r from-emerald-600 to-emerald-400 rounded-full transition-all duration-300"
                      style={{ width: `${voteProgressPct}%` }}
                    ></div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Card 2: Chương trình kỳ họp & Lịch sử phiếu của tôi */}
          <div className="bg-white rounded-3xl shadow-md border border-amber-200/80 overflow-hidden">
            <div className="bg-[#fcf5e3] border-b border-amber-200/80 px-4 py-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#8b111a] font-black text-xs uppercase tracking-wider">
                <FileText className="w-4 h-4 text-[#a61922]" />
                <span>Chỉ tiêu & Phiếu của tôi</span>
              </div>
              <span className="text-[10px] font-bold text-slate-600 bg-white border border-amber-200 px-2 py-0.5 rounded-full">
                {publishedCount}/{agendas.length} đã công bố
              </span>
            </div>

            <div className="p-3 space-y-2 max-h-[420px] overflow-y-auto">
              {agendas.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6 italic">
                  Chưa có chỉ tiêu biểu quyết nào trong kỳ họp.
                </p>
              ) : (
                agendas.map((ag, idx) => {
                  const resItem = allResults.find(r => r.agenda?.id === ag.id);
                  const myEntry = resItem?.delegate_status_list?.find(d => d.id === currentDelegate.id);
                  const personalChoice = myEntry?.has_voted ? myEntry.choice : null;
                  const isCurrent = currentAgenda?.id === ag.id;
                  const isPublished = ag.status === 'published';
                  const rule = getPassThresholdInfo(ag.required_ratio, totalDelegates);

                  return (
                    <div
                      key={ag.id}
                      className={`p-3 rounded-2xl border text-xs transition-colors ${
                        isCurrent
                          ? 'bg-[#fff8e7] border-[#a61922] ring-1 ring-[#a61922]/25 shadow-sm'
                          : isPublished
                          ? 'bg-slate-50/70 border-slate-200'
                          : 'bg-white border-slate-200/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`font-black font-mono text-[11px] px-1.5 py-0.5 rounded ${
                            isCurrent ? 'bg-[#8b111a] text-amber-200' : 'bg-red-50 text-[#8b111a]'
                          }`}>
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <span className="font-mono font-bold text-[10px] text-slate-500 truncate">
                            {ag.code}
                          </span>
                        </div>

                        {isPublished && resItem ? (
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase shrink-0 ${
                            resItem.is_passed
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                              : 'bg-rose-100 text-rose-800 border border-rose-300'
                          }`}>
                            {resItem.is_passed ? 'Thông qua' : 'Chưa đạt'}
                          </span>
                        ) : ag.status === 'voting' ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-red-100 text-[#8b111a] border border-red-200 shrink-0">
                            Đang vote
                          </span>
                        ) : isCurrent ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-amber-200 text-amber-900 shrink-0">
                            Đang chọn
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-400 font-semibold italic shrink-0">
                            Chờ
                          </span>
                        )}
                      </div>

                      <p className="font-bold text-slate-800 text-[12px] leading-snug line-clamp-2">
                        {ag.title}
                      </p>

                      <div className="mt-2 pt-1.5 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                        <span className="text-slate-500 font-medium">
                          {ag.default_duration || 30}s • {rule.short}
                        </span>

                        {personalChoice ? (
                          <span className={`font-extrabold px-2 py-0.5 rounded-full ${
                            personalChoice === 'agree'
                              ? 'bg-emerald-100 text-emerald-800'
                              : personalChoice === 'disagree'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}>
                            Bạn: {personalChoice === 'agree' ? 'Tán thành' : personalChoice === 'disagree' ? 'K.Tán thành' : 'K.Ý kiến'}
                          </span>
                        ) : isPublished && resItem ? (
                          <span className="font-mono font-bold text-slate-600">
                            {resItem.agree_count}/{resItem.total_delegates} ({resItem.agree_percent_total}%)
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </aside>
      </main>

      {/* Footer trang nhã */}
      <footer className="text-center text-xs text-slate-500 font-medium px-4">
        Hội đồng nhân dân xã Phước Trà • Thiết bị biểu quyết điện tử đại biểu
      </footer>
    </div>
  );
}
