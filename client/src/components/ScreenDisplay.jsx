import React, { useEffect, useState, useRef } from 'react';
import confetti from 'canvas-confetti';
import { Maximize2, Minimize2, CheckCircle2, XCircle, HelpCircle, Users, Award, Shield, Check, Volume2, VolumeX, Clock } from 'lucide-react';
import NationalEmblem from './NationalEmblem';
import NationalFlag from './NationalFlag';
import { sounds } from '../utils/sound';

export default function ScreenDisplay({ state }) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('evote_screen_sound_enabled') !== 'false';
    }
    return true;
  });
  const prevVotingStatusRef = useRef(state.voting_status);
  const prevVotingKeyRef = useRef('');
  const prevPublishedKeyRef = useRef('');
  const lastCountdownTickRef = useRef(null);

  const session = state.session;
  const currentAgenda = state.currentAgenda;
  const results = state.results;
  const allResults = state.allResults || [];
  const votingStatus = state.voting_status; // 'idle' | 'voting' | 'locked' | 'published'
  const timeRemaining = state.time_remaining;
  const globalAudioEnabled = state.configs?.audio_chime !== false;
  const effectiveSoundEnabled = soundEnabled && globalAudioEnabled;

  useEffect(() => {
    sounds.bindAutoUnlock();
  }, []);

  useEffect(() => {
    sounds.setEnabled(effectiveSoundEnabled);
  }, [effectiveSoundEnabled]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    localStorage.setItem('evote_screen_sound_enabled', String(next));
    sounds.setEnabled(next && globalAudioEnabled);
    if (next && globalAudioEnabled) {
      sounds.unlock();
      sounds.playTestChime();
    }
  };

  // Nhạc báo hội trường khi bắt đầu / khóa / công bố kết quả biểu quyết
  useEffect(() => {
    const prevStatus = prevVotingStatusRef.current;
    const votingKey = votingStatus === 'voting' ? `${currentAgenda?.id || 'none'}` : '';
    const publishedKey = votingStatus === 'published' ? `${results?.agenda?.id || currentAgenda?.id || 'none'}` : '';

    if (votingStatus === 'voting' && votingKey && prevVotingKeyRef.current !== votingKey) {
      prevVotingKeyRef.current = votingKey;
      prevPublishedKeyRef.current = '';
      lastCountdownTickRef.current = null;
      sounds.playStartVoting();
    } else if (votingStatus !== 'voting') {
      prevVotingKeyRef.current = '';
      lastCountdownTickRef.current = null;
      if (prevStatus === 'voting' && votingStatus === 'locked') {
        sounds.playVotingLocked();
      }
    }

    if (votingStatus === 'published' && publishedKey && prevPublishedKeyRef.current !== publishedKey) {
      prevPublishedKeyRef.current = publishedKey;
      sounds.playResultPublished(Boolean(results?.is_passed));
    }

    prevVotingStatusRef.current = votingStatus;
  }, [votingStatus, currentAgenda?.id, results?.agenda?.id, results?.is_passed]);

  // Nhạc nền liên tục trên loa hội trường trong suốt thời gian biểu quyết
  useEffect(() => {
    if (votingStatus !== 'voting' || !effectiveSoundEnabled) {
      sounds.stopVotingMusic();
      return;
    }
    const startDelay = setTimeout(() => {
      sounds.startVotingMusic(1.0);
    }, 1200);
    return () => {
      clearTimeout(startDelay);
      sounds.stopVotingMusic();
    };
  }, [votingStatus, effectiveSoundEnabled]);

  // Tiếng tíc nhắc 5 giây cuối trên loa hội trường
  useEffect(() => {
    if (
      votingStatus === 'voting' &&
      effectiveSoundEnabled &&
      typeof timeRemaining === 'number' &&
      timeRemaining > 0 &&
      timeRemaining <= 5 &&
      lastCountdownTickRef.current !== timeRemaining
    ) {
      lastCountdownTickRef.current = timeRemaining;
      sounds.playCountdownTick(timeRemaining);
    }
  }, [votingStatus, timeRemaining, effectiveSoundEnabled]);

  // Hiệu ứng pháo hoa khi công bố kết quả và Nghị quyết được thông qua
  useEffect(() => {
    if (votingStatus === 'published' && results && results.is_passed) {
      confetti({
        particleCount: 130,
        spread: 95,
        origin: { y: 0.62 }
      });
    }
  }, [votingStatus, results?.is_passed, results?.agenda?.id]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
  };

  const delegates = state.delegates || [];
  const presentCount = delegates.filter(d => d.is_present).length;
  const totalDelegates = Math.max(session?.total_delegates || 0, delegates.length) || 17;
  const presentDelegates = delegates.length > 0 ? presentCount : (results?.present_delegates ?? totalDelegates);
  const absentDelegates = Math.max(0, totalDelegates - presentDelegates);
  const totalVoted = results?.total_voted || 0;
  const notVotedCount = Math.max(0, presentDelegates - totalVoted);
  const voteProgressPercent = presentDelegates > 0 ? Math.min(100, Math.round((totalVoted / presentDelegates) * 100)) : 0;
  const delegateStatusList = results?.delegate_status_list || delegates.map(d => ({
    id: d.id,
    seat_number: d.seat_number,
    name: d.name,
    is_present: d.is_present,
    is_online: d.is_online,
    has_voted: false
  }));

  // Thông số vòng tròn đồng hồ đếm ngược SVG
  const totalVoteDuration = Math.max(1, parseInt(state.voting_duration || currentAgenda?.default_duration, 10) || 30);
  const safeRemaining = Math.max(0, parseInt(timeRemaining, 10) || 0);
  const timerRatio = Math.min(1, Math.max(0, safeRemaining / totalVoteDuration));
  const isUrgentTime = votingStatus === 'voting' && safeRemaining <= 10;
  const isCriticalTime = votingStatus === 'voting' && safeRemaining <= 5;
  const ringRadius = 64;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - timerRatio);

  const agreeBarPct = totalDelegates > 0 ? Math.min(100, ((results?.agree_count || 0) / totalDelegates) * 100) : 0;
  const disagreeBarPct = totalDelegates > 0 ? Math.min(100, ((results?.disagree_count || 0) / totalDelegates) * 100) : 0;
  const neutralBarPct = totalDelegates > 0 ? Math.min(100, ((results?.neutral_count || 0) / totalDelegates) * 100) : 0;

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top,_rgba(153,27,27,0.32)_0%,_#0b1326_48%,_#060a16_100%)] text-white flex flex-col justify-between p-4 md:p-6 select-none overflow-x-hidden font-sans relative">
      {/* Viền vàng đồng trang trọng trên cùng */}
      <div className="fixed inset-x-0 top-0 h-1 bg-gradient-to-r from-[#7f1019] via-amber-400 to-[#7f1019] z-40 pointer-events-none"></div>

      {/* 1. KHỐI TIÊU ĐỀ TRANG TRỌNG CHUẨN CƠ QUAN NHÀ NƯỚC */}
      <header className="border-b-2 border-amber-400/40 pb-4 relative">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Biểu trưng Quốc huy & Tiêu ngữ Quốc gia */}
          <div className="flex items-center gap-4 md:gap-5">
            <div className="p-2 rounded-full bg-amber-300/10 ring-2 ring-amber-400/45 shadow-[0_0_28px_rgba(250,204,21,0.18)] shrink-0">
              <NationalEmblem size={72} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <NationalFlag className="w-6 h-4 shadow-md ring-1 ring-white/25" />
                <p className="text-[11px] md:text-xs uppercase tracking-[0.18em] text-amber-300 font-black">
                  CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
                </p>
                <span className="hidden sm:inline text-amber-400/60">•</span>
                <p className="text-[11px] md:text-xs tracking-wider text-amber-100/90 font-semibold border-b border-amber-400/40 pb-0.5">
                  Độc lập - Tự do - Hạnh phúc
                </p>
              </div>
              <h1 className="text-xl md:text-3xl font-black uppercase tracking-wide text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)] leading-tight">
                {session ? session.name : "HỘI ĐỒNG NHÂN DÂN XÃ PHƯỚC TRÀ"}
              </h1>
              <p className="text-xs md:text-sm text-slate-300/90 font-medium mt-0.5">
                Địa điểm: {session ? session.location : "Hội trường UBND xã Phước Trà"} • Ngày {session?.date || new Date().toLocaleDateString('vi-VN')}
              </p>
            </div>
          </div>

          {/* Nút Âm báo & Toàn màn hình */}
          <div className="flex items-center gap-2.5 self-end lg:self-center shrink-0">
            <button
              type="button"
              onClick={handleToggleSound}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl transition border shadow-md text-xs font-bold ${
                effectiveSoundEnabled
                  ? 'bg-emerald-900/60 hover:bg-emerald-800/70 text-emerald-200 border-emerald-500/50'
                  : 'bg-slate-900/80 hover:bg-slate-800 text-slate-400 border-slate-700'
              }`}
              title={effectiveSoundEnabled ? 'Âm báo hội trường đang bật (nhấn để tắt)' : (globalAudioEnabled ? 'Nhấn để bật & mở khóa loa hội trường' : 'Thư ký đã tắt âm báo toàn hội trường')}
            >
              {effectiveSoundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              <span className="hidden sm:inline">{effectiveSoundEnabled ? 'Âm báo bật' : 'Tắt tiếng'}</span>
            </button>

            <button
              onClick={toggleFullscreen}
              className="p-2.5 bg-slate-900/80 hover:bg-slate-800 text-slate-300 hover:text-amber-300 rounded-xl transition border border-slate-700 shadow-md"
              title="Chế độ toàn màn hình F11"
            >
              {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Thanh Thông Số Đại Biểu Hội Trường */}
        <div className="grid grid-cols-3 gap-3 mt-4">
          <div className="bg-slate-900/70 backdrop-blur border border-slate-700/80 border-t-2 border-t-amber-400 rounded-2xl px-4 py-2.5 flex items-center justify-between shadow-lg">
            <div className="flex items-center gap-2 text-slate-300 text-[11px] md:text-xs uppercase font-bold tracking-wide">
              <Users className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="truncate">Tổng số ĐB triệu tập</span>
            </div>
            <span className="text-xl md:text-2xl font-black text-amber-300 font-mono tabular-nums">
              {totalDelegates} <span className="text-xs text-slate-400 font-sans font-semibold">ĐB</span>
            </span>
          </div>

          <div className="bg-slate-900/70 backdrop-blur border border-slate-700/80 border-t-2 border-t-emerald-400 rounded-2xl px-4 py-2.5 flex items-center justify-between shadow-lg">
            <div className="flex items-center gap-2 text-slate-300 text-[11px] md:text-xs uppercase font-bold tracking-wide">
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">Đại biểu có mặt</span>
            </div>
            <span className="text-xl md:text-2xl font-black text-emerald-400 font-mono tabular-nums">
              {presentDelegates} <span className="text-xs text-slate-400 font-sans font-semibold">({totalDelegates > 0 ? Math.round((presentDelegates / totalDelegates) * 100) : 0}%)</span>
            </span>
          </div>

          <div className="bg-slate-900/70 backdrop-blur border border-slate-700/80 border-t-2 border-t-rose-400 rounded-2xl px-4 py-2.5 flex items-center justify-between shadow-lg">
            <div className="flex items-center gap-2 text-slate-300 text-[11px] md:text-xs uppercase font-bold tracking-wide">
              <Shield className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="truncate">Đại biểu vắng mặt</span>
            </div>
            <span className="text-xl md:text-2xl font-black text-rose-400 font-mono tabular-nums">
              {absentDelegates} <span className="text-xs text-slate-400 font-sans font-semibold">ĐB</span>
            </span>
          </div>
        </div>
      </header>

      {/* 2. KHỐI TRUNG TÂM: NỘI DUNG BIỂU QUYẾT & TIẾN ĐỘ THỜI GIAN THỰC */}
      <main className="my-5 flex-1 flex flex-col justify-center">
        {currentAgenda ? (
          <div className="max-w-6xl mx-auto w-full">
            {/* THẺ TÊN NGHỊ QUYẾT / CHỈ TIÊU */}
            <div className="bg-gradient-to-b from-[#131d35]/95 via-[#10182b]/95 to-[#0c1324]/95 border border-amber-400/45 rounded-3xl p-6 md:p-9 text-center shadow-[0_20px_70px_rgba(0,0,0,0.45),0_0_40px_rgba(250,204,21,0.06)] relative overflow-hidden">
              {/* Họa tiết góc vàng đồng trang trọng */}
              <div className="absolute top-3 left-3 w-7 h-7 border-t-2 border-l-2 border-amber-400/60 rounded-tl-lg pointer-events-none"></div>
              <div className="absolute top-3 right-3 w-7 h-7 border-t-2 border-r-2 border-amber-400/60 rounded-tr-lg pointer-events-none"></div>
              <div className="absolute bottom-3 left-3 w-7 h-7 border-b-2 border-l-2 border-amber-400/60 rounded-bl-lg pointer-events-none"></div>
              <div className="absolute bottom-3 right-3 w-7 h-7 border-b-2 border-r-2 border-amber-400/60 rounded-br-lg pointer-events-none"></div>

              <div className="inline-flex items-center gap-2 bg-gradient-to-r from-amber-300 via-yellow-400 to-amber-300 text-slate-950 font-black text-xs md:text-sm uppercase px-5 py-1.5 rounded-full mb-4 shadow-lg tracking-wider">
                <span>CHỈ TIÊU BIỂU QUYẾT SỐ {String(currentAgenda.order_num || 1).padStart(2, '0')}</span>
                <span className="opacity-50">•</span>
                <span className="font-mono">{currentAgenda.code}</span>
              </div>

              <h2 className="text-2xl md:text-4xl font-black text-white leading-tight uppercase tracking-wide max-w-5xl mx-auto drop-shadow">
                {currentAgenda.title}
              </h2>

              {currentAgenda.description && (
                <p className="mt-3 text-slate-300/95 text-sm md:text-base font-normal max-w-4xl mx-auto leading-relaxed">
                  {currentAgenda.description}
                </p>
              )}

              {/* TRẠNG THÁI 0: CHỜ MỞ BIỂU QUYẾT */}
              {votingStatus === 'idle' && (
                <div className="mt-7 pt-6 border-t border-amber-400/20 flex flex-col items-center gap-2.5">
                  <div className="inline-flex items-center gap-2.5 bg-slate-800/80 border border-amber-400/35 text-amber-200 px-6 py-2.5 rounded-full text-sm md:text-base font-bold tracking-wide">
                    <Clock className="w-5 h-5 text-amber-400" />
                    <span>CHỜ CHỦ TỌA PHÁT LỆNH BIỂU QUYẾT</span>
                    <span className="text-slate-400">•</span>
                    <span className="font-mono text-amber-300">{currentAgenda.default_duration || 30}s</span>
                  </div>
                </div>
              )}

              {/* TRẠNG THÁI 1: ĐANG BIỂU QUYẾT (VÒNG TRÒN ĐẾM NGƯỢC & TIẾN ĐỘ BỎ PHIẾU) */}
              {votingStatus === 'voting' && (
                <div className="mt-7 pt-6 border-t border-amber-400/25">
                  <div className="flex flex-col md:flex-row items-center justify-center gap-8 md:gap-14">
                    {/* Đồng hồ đếm ngược tròn SVG */}
                    <div className="flex flex-col items-center shrink-0">
                      <span className={`text-[11px] font-black uppercase tracking-[0.2em] mb-2 ${
                        isCriticalTime ? 'text-rose-400' : isUrgentTime ? 'text-amber-300' : 'text-amber-200/90'
                      }`}>
                        THỜI GIAN CÒN LẠI
                      </span>
                      <div className={`relative w-40 h-40 flex items-center justify-center ${isCriticalTime ? 'animate-pulse' : ''}`}>
                        <svg className="w-40 h-40 -rotate-90" viewBox="0 0 150 150">
                          <circle
                            cx="75"
                            cy="75"
                            r={ringRadius}
                            fill="rgba(10,16,32,0.85)"
                            stroke="rgba(148,163,184,0.22)"
                            strokeWidth="10"
                          />
                          <circle
                            cx="75"
                            cy="75"
                            r={ringRadius}
                            fill="none"
                            stroke={isCriticalTime ? '#ef4444' : isUrgentTime ? '#f59e0b' : '#facc15'}
                            strokeWidth="10"
                            strokeLinecap="round"
                            strokeDasharray={ringCircumference}
                            strokeDashoffset={ringDashOffset}
                            style={{ transition: 'stroke-dashoffset 0.35s linear, stroke 0.25s ease' }}
                          />
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                          <span className={`font-mono font-black text-5xl tabular-nums leading-none ${
                            isCriticalTime ? 'text-rose-400' : isUrgentTime ? 'text-amber-300' : 'text-white'
                          }`}>
                            {safeRemaining}
                          </span>
                          <span className="text-[11px] font-bold uppercase tracking-widest text-slate-400 mt-1">
                            giây / {totalVoteDuration}s
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Tiến độ số lượng đại biểu đã bỏ phiếu */}
                    <div className="flex-1 w-full max-w-xl text-left">
                      <div className="flex items-end justify-between text-sm md:text-base font-bold text-slate-200 mb-2.5">
                        <span className="uppercase tracking-wide text-amber-200">Tiến độ biểu quyết hội trường</span>
                        <span className="font-mono text-amber-300 text-xl md:text-2xl tabular-nums">
                          {totalVoted}/{presentDelegates} <span className="text-sm text-slate-300">ĐB ({voteProgressPercent}%)</span>
                        </span>
                      </div>

                      <div className="w-full bg-slate-950/90 h-8 rounded-full p-1 border border-amber-400/35 overflow-hidden shadow-inner">
                        <div
                          className="h-full bg-gradient-to-r from-emerald-500 via-green-400 to-emerald-300 rounded-full transition-all duration-300 shadow"
                          style={{ width: `${voteProgressPercent}%` }}
                        ></div>
                      </div>

                      <div className="grid grid-cols-3 gap-2.5 mt-3.5 text-center text-xs">
                        <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-xl py-2 px-3">
                          <span className="text-emerald-300 font-bold">Đã bấm: </span>
                          <b className="font-mono text-emerald-200 text-sm tabular-nums">{totalVoted}</b>
                        </div>
                        <div className="bg-amber-950/50 border border-amber-500/40 rounded-xl py-2 px-3">
                          <span className="text-amber-300 font-bold">Chưa bấm: </span>
                          <b className="font-mono text-amber-200 text-sm tabular-nums">{notVotedCount}</b>
                        </div>
                        <div className="bg-rose-950/50 border border-rose-500/40 rounded-xl py-2 px-3">
                          <span className="text-rose-300 font-bold">Vắng mặt: </span>
                          <b className="font-mono text-rose-200 text-sm tabular-nums">{absentDelegates}</b>
                        </div>
                      </div>

                      <p className="text-xs text-slate-400 mt-2.5 italic text-center md:text-left">
                        * Kính mời Quý đại biểu chạm chọn phương án biểu quyết trên máy tính bảng cá nhân
                      </p>
                    </div>
                  </div>

                  {/* SƠ ĐỒ GHẾ ĐẠI BIỂU HỘI TRƯỜNG THEO THỜI GIAN THỰC */}
                  <div className="mt-6 pt-5 border-t border-slate-700/60">
                    <div className="flex flex-wrap items-center justify-center gap-4 text-[11px] font-bold text-slate-400 mb-3">
                      <span className="uppercase tracking-wider text-amber-200/90">
                        Sơ đồ biểu quyết ({delegateStatusList.length} đại biểu):
                      </span>
                      <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></i>Đã biểu quyết</span>
                      <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block"></i>Chưa biểu quyết</span>
                      <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block"></i>Vắng mặt</span>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                      {delegateStatusList.map((del) => {
                        const isAbsent = !del.is_present;
                        const voted = del.is_present && del.has_voted;
                        return (
                          <div
                            key={del.id}
                            title={`${del.seat_number} - ${del.name}: ${isAbsent ? 'Vắng mặt' : (voted ? 'Đã bỏ phiếu' : 'Chưa bỏ phiếu')}`}
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                              isAbsent
                                ? 'bg-rose-950/45 border-rose-700/80 text-rose-300/80'
                                : voted
                                ? 'bg-emerald-950/85 border-emerald-500 text-emerald-200 ring-1 ring-emerald-400/40'
                                : 'bg-slate-900/90 border-slate-700 text-slate-300'
                            }`}
                          >
                            <span className="w-2 h-2 rounded-full shrink-0" style={{
                              backgroundColor: isAbsent ? '#EF4444' : (voted ? '#10B981' : '#F59E0B')
                            }}></span>
                            <span className="font-mono font-bold">{del.seat_number}</span>
                            <span className="hidden sm:inline text-[11px] truncate max-w-[90px]">{del.name.split(' ').slice(-1)[0]}</span>
                            {isAbsent && <span className="text-[10px] font-bold text-rose-400">(Vắng)</span>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* TRẠNG THÁI 2: ĐÃ KHÓA BIỂU QUYẾT */}
              {votingStatus === 'locked' && (
                <div className="mt-8 pt-6 border-t border-amber-400/25 text-center">
                  <div className="inline-flex items-center gap-3 bg-amber-500/15 text-amber-300 border-2 border-amber-400/50 px-7 py-3.5 rounded-2xl text-base md:text-lg font-black tracking-wide shadow-lg">
                    <span className="w-3 h-3 bg-amber-400 rounded-full animate-ping"></span>
                    <span>ĐÃ KHÓA BIỂU QUYẾT • ĐANG TỔNG HỢP KẾT QUẢ ĐỂ CÔNG BỐ</span>
                  </div>
                </div>
              )}

              {/* TRẠNG THÁI 3: CÔNG BỐ KẾT QUẢ */}
              {votingStatus === 'published' && results && (
                <div className="mt-7 pt-6 border-t border-amber-400/25">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-6">
                    {/* Cột 1: TÁN THÀNH */}
                    <div className="bg-gradient-to-b from-emerald-950/90 to-emerald-900/55 border-2 border-emerald-400/80 rounded-2xl p-5 text-center shadow-xl">
                      <div className="flex items-center justify-center gap-2 text-emerald-300 font-black text-base md:text-lg uppercase tracking-wide mb-1">
                        <CheckCircle2 className="w-6 h-6" />
                        <span>TÁN THÀNH</span>
                      </div>
                      <div className="text-5xl md:text-6xl font-black font-mono tabular-nums text-emerald-300 my-2 drop-shadow">
                        {results.agree_count}
                      </div>
                      <div className="w-full bg-slate-950/70 h-2.5 rounded-full overflow-hidden my-2.5">
                        <div className="h-full bg-gradient-to-r from-emerald-500 to-green-300 rounded-full transition-all duration-700" style={{ width: `${agreeBarPct}%` }}></div>
                      </div>
                      <div className="text-sm font-bold text-white">
                        {results.agree_percent_present}% <span className="text-xs text-emerald-200/80 font-normal">(ĐB có mặt)</span>
                      </div>
                      <div className="text-xs text-emerald-300 font-semibold mt-0.5">
                        {results.agree_percent_total}% <span className="text-slate-300/80 font-normal">(Tổng triệu tập)</span>
                      </div>
                    </div>

                    {/* Cột 2: KHÔNG TÁN THÀNH */}
                    <div className="bg-gradient-to-b from-rose-950/90 to-rose-900/55 border-2 border-rose-400/80 rounded-2xl p-5 text-center shadow-xl">
                      <div className="flex items-center justify-center gap-2 text-rose-300 font-black text-base md:text-lg uppercase tracking-wide mb-1">
                        <XCircle className="w-6 h-6" />
                        <span>KHÔNG TÁN THÀNH</span>
                      </div>
                      <div className="text-5xl md:text-6xl font-black font-mono tabular-nums text-rose-300 my-2 drop-shadow">
                        {results.disagree_count}
                      </div>
                      <div className="w-full bg-slate-950/70 h-2.5 rounded-full overflow-hidden my-2.5">
                        <div className="h-full bg-gradient-to-r from-rose-500 to-red-300 rounded-full transition-all duration-700" style={{ width: `${disagreeBarPct}%` }}></div>
                      </div>
                      <div className="text-sm font-bold text-white">
                        {results.disagree_percent_present}% <span className="text-xs text-rose-200/80 font-normal">(ĐB có mặt)</span>
                      </div>
                      <div className="text-xs text-rose-300 font-semibold mt-0.5">
                        {results.disagree_count > 0 ? ((results.disagree_count / totalDelegates) * 100).toFixed(1) : "0.0"}% <span className="text-slate-300/80 font-normal">(Tổng triệu tập)</span>
                      </div>
                    </div>

                    {/* Cột 3: KHÔNG CÓ Ý KIẾN */}
                    <div className="bg-gradient-to-b from-amber-950/90 to-amber-900/55 border-2 border-amber-400/80 rounded-2xl p-5 text-center shadow-xl">
                      <div className="flex items-center justify-center gap-2 text-amber-300 font-black text-base md:text-lg uppercase tracking-wide mb-1">
                        <HelpCircle className="w-6 h-6" />
                        <span>KHÔNG Ý KIẾN</span>
                      </div>
                      <div className="text-5xl md:text-6xl font-black font-mono tabular-nums text-amber-300 my-2 drop-shadow">
                        {results.neutral_count}
                      </div>
                      <div className="w-full bg-slate-950/70 h-2.5 rounded-full overflow-hidden my-2.5">
                        <div className="h-full bg-gradient-to-r from-amber-500 to-yellow-300 rounded-full transition-all duration-700" style={{ width: `${neutralBarPct}%` }}></div>
                      </div>
                      <div className="text-sm font-bold text-white">
                        {results.neutral_percent_present}% <span className="text-xs text-amber-200/80 font-normal">(ĐB có mặt)</span>
                      </div>
                      <div className="text-xs text-amber-300 font-semibold mt-0.5">
                        {results.neutral_count > 0 ? ((results.neutral_count / totalDelegates) * 100).toFixed(1) : "0.0"}% <span className="text-slate-300/80 font-normal">(Tổng triệu tập)</span>
                      </div>
                    </div>
                  </div>

                  {/* KHỐI KẾT LUẬN TRANG TRỌNG */}
                  <div className={`p-5 md:p-6 rounded-2xl border-2 shadow-2xl flex items-center justify-center gap-4 ${
                    results.is_passed
                      ? 'bg-gradient-to-r from-[#065f46] via-[#047857] to-[#065f46] border-amber-300 text-white shadow-[0_0_40px_rgba(16,185,129,0.28)]'
                      : 'bg-gradient-to-r from-[#881337] via-[#9f1239] to-[#881337] border-rose-300 text-white'
                  }`}>
                    <div className="p-2.5 rounded-full bg-amber-300/20 border border-amber-300/50 shrink-0">
                      <Award className="w-10 h-10 md:w-12 md:h-12 text-amber-300" />
                    </div>
                    <div className="text-left">
                      <h3 className="text-xl md:text-3xl font-black uppercase tracking-wide drop-shadow">
                        {results.is_passed ? "NGHỊ QUYẾT ĐÃ ĐƯỢC HỘI ĐỒNG NHÂN DÂN THÔNG QUA" : "CHƯA ĐỦ ĐIỀU KIỆN THÔNG QUA NGHỊ QUYẾT"}
                      </h3>
                      <p className="text-xs md:text-sm text-amber-100 font-medium mt-0.5">
                        Căn cứ quy chế: Tỷ lệ tán thành đạt <b className="text-white">{results.agree_percent_total}%</b> ({results.agree_count}/{results.total_delegates} ĐB triệu tập) • Yêu cầu {
                          (results.required_ratio >= 0.66 && results.required_ratio <= 0.67)
                            ? '≥ 2/3'
                            : `> ${Math.round((results.required_ratio || 0.5) * 100)}%`
                        }
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="max-w-2xl mx-auto text-center py-12 px-8 bg-[#10182b]/90 border border-amber-400/40 rounded-3xl shadow-2xl">
            <div className="p-2 rounded-full bg-amber-300/10 ring-2 ring-amber-400/40 inline-block mb-4">
              <NationalEmblem size={88} />
            </div>
            <h2 className="text-xl md:text-2xl font-black text-amber-200 uppercase tracking-wide">
              {allResults.length === 0 ? "CHƯA CÓ CHỈ TIÊU BIỂU QUYẾT NÀO" : "CHỜ CHỦ TỌA PHÁT LỆNH BIỂU QUYẾT"}
            </h2>
            <p className="text-sm text-slate-300 mt-2 max-w-md mx-auto leading-relaxed">
              {allResults.length === 0
                ? "Kỳ họp hiện chưa có danh mục chỉ tiêu biểu quyết. Thư ký kỳ họp vui lòng thêm các nội dung dự thảo Nghị quyết trong trang Quản trị."
                : "Hội đồng nhân dân đang thảo luận. Khi Chủ tọa phát lệnh biểu quyết, nội dung và đồng hồ đếm ngược sẽ tự động xuất hiện trên màn hình này."}
            </p>
          </div>
        )}
      </main>

      {/* 3. BẢNG TỔNG HỢP XUYÊN SUỐT CÁC CHỈ TIÊU TRONG KỲ HỌP */}
      {allResults.length > 0 && (
        <footer className="border-t border-amber-400/25 pt-3 mt-auto">
          <h3 className="text-[11px] font-black uppercase tracking-[0.16em] text-amber-300/95 mb-2.5 flex items-center gap-2">
            <span>TIẾN TRÌNH CÁC CHỈ TIÊU BIỂU QUYẾT TRONG KỲ HỌP</span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {allResults.map((item, index) => {
              const ag = item.agenda;
              if (!ag) return null;
              const isDone = ag.status === 'published';
              const isCurrent = currentAgenda && currentAgenda.id === ag.id;

              return (
                <div
                  key={ag.id}
                  className={`p-3 rounded-xl border text-xs flex flex-col justify-between transition-colors ${
                    isCurrent
                      ? 'bg-[#17223d] border-amber-400 ring-1 ring-amber-400/40 shadow-lg'
                      : isDone
                      ? 'bg-slate-900/85 border-slate-700/90'
                      : 'bg-slate-950/60 border-slate-800/90 text-slate-400'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-black text-amber-300 font-mono">NQ {String(index + 1).padStart(2, '0')}</span>
                      {isDone ? (
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase ${
                          item.is_passed ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                        }`}>
                          {item.is_passed ? 'Thông qua' : 'Chưa đạt'}
                        </span>
                      ) : (
                        <span className={`text-[10px] font-semibold italic ${ag.status === 'voting' ? 'text-amber-300' : 'text-slate-400'}`}>
                          {ag.status === 'voting' ? 'Đang biểu quyết...' : 'Chờ biểu quyết'}
                        </span>
                      )}
                    </div>
                    <p className="font-semibold text-slate-100 line-clamp-2 text-[11px] leading-snug">
                      {ag.title}
                    </p>
                  </div>

                  {isDone && (
                    <div className="mt-2 pt-1.5 border-t border-slate-800 text-[10px] text-slate-300 flex justify-between font-mono">
                      <span>Tán thành: <b className="text-emerald-300">{item.agree_count}/{item.total_delegates}</b></span>
                      <span>Tỷ lệ: <b className="text-amber-300">{item.agree_percent_total}%</b></span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </footer>
      )}
    </div>
  );
}
