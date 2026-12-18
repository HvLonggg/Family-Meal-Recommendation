import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';

import { DragonMascot, type DragonMood } from '@/components/assistant/DragonMascot';
import { useLipSync } from '@/components/assistant/lipSync';
import { AlarmSetup } from '@/components/cooking/AlarmSetup';
import { CookSheet } from '@/components/cooking/CookSheet';
import { CookTimerTray } from '@/components/cooking/CookTimerTray';
import { CookVoiceDock, type DockState } from '@/components/cooking/CookVoiceDock';
import { AppIcon } from '@/components/common/AppIcon';
import { hasRecipeSteps, type Recipe } from '@/data/recipes';
import { useUserPreferences } from '@/features/account/preferences';
import { sendAssistantMessage, streamAssistantMessage } from '@/features/assistant/assistantApi';
import {
  closeTimerNotification,
  enableTimerNotifications,
  notificationPermission,
  registerCookWorker,
  requestWakeLock,
  showTimerNotification,
  startRinging,
  stopRinging,
  unlockAudio,
  type PushState,
} from '@/features/cooking/alarm';
import {
  askCompanion,
  getPushConfig,
  logCooked,
  savePushSubscription,
  type CompanionReply,
} from '@/features/cooking/cookingApi';
import { resetVoiceVariety, stepLines, vary, voiceLines } from '@/features/cooking/cookScript';
import {
  buildCookSteps,
  cookDishParam,
  loadProgress,
  parseCookDishes,
  saveProgress,
  stepIngredients,
  type CookProgress,
  type CookStep,
} from '@/features/cooking/cookSession';
import {
  clockText,
  formatClock,
  parseSpokenDuration,
  roughDuration,
  spokenDuration,
  type ClockTarget,
} from '@/features/cooking/durations';
import {
  isRinging,
  MIN_TIMER_SECONDS,
  pickTimer,
  useCookTimers,
  type CookTimer,
} from '@/features/cooking/useCookTimers';
import {
  cleanUtterance,
  coreWordCount,
  isFreeQuestion,
  parseVoiceCommands,
  type AdjustMode,
  type VoiceCommand,
} from '@/features/cooking/voiceCommands';
import { useI18n } from '@/features/i18n/I18nContext';
import { useRecipeCatalog } from '@/features/i18n/recipeContent';
import { createTextStream, useVoiceConversation, type StreamingReply } from '@/features/voice';
import { errorMessage } from '@/lib/errors';
import { fitDishCutout } from '@/lib/fitDishCutout';

type Phase = 'intro' | 'cooking' | 'done';
type Dish = { recipe: Recipe; servings: number; planItemId?: string };
type SheetTabId = 'ingredients' | 'steps' | 'settings';
type VoicePrefs = { autoRead: boolean; muted: boolean };

const SNOOZE_SECONDS = 300;
// Im lặng quá lâu ở một bước (không có chuông nào chạy): Chú Rồng hỏi thăm một lần.
const CHECK_IN_MS = 4 * 60 * 1000;
// Câu lệnh rõ ràng, ngắn: xử lý ngay trên máy cho nhanh; câu khác hỏi AI phụ bếp.
const QUICK_COMMANDS = new Set<VoiceCommand['type']>([
  'done',
  'notDone',
  'repeat',
  'back',
  'stopAlarm',
  'pause',
  'exit',
  'timerStatus',
  'ingredients',
]);
// Lệnh về chuông có thể dài hơn ("thêm 5 phút cho nồi xương"), vẫn xử lý ngay trên máy.
const TIMER_COMMANDS = new Set<VoiceCommand['type']>(['adjustTimer', 'cancelTimer', 'timerStatus']);
// Nhảy bước, hỏi định lượng, đổi khẩu phần: trả lời chắc chắn từ dữ liệu món, không cần AI.
const LOCAL_COMMANDS = new Set<VoiceCommand['type']>(['goto', 'amount', 'servings']);
// Tiếng đệm/đáp lại lọt vào micro ("ừ", "dạ"): bỏ qua, không hỏi lại "bạn nói gì".
const FILLER_ONLY = new Set(['ừ', 'ừm', 'ờ', 'à', 'ơ', 'dạ', 'vâng', 'ừ ừ', 'hừm', 'um', 'uh']);
const ALARM_REPLIES = new Set<VoiceCommand['type']>(['done', 'stopAlarm', 'notDone']);
const MAX_LOG = 8;
const COMPANION_TIMEOUT_MS = 10_000;
// Ngắt lời bằng giọng ("dừng lại") khi rồng đang nói. Trên điện thoại, mở micro lúc đang phát loa
// hay làm tắt tiếng/ngắt giọng đọc nên chỉ dùng nút "Dừng nói".
const BARGE_IN_SUPPORTED =
  typeof navigator !== 'undefined' && !/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);

const ALARM_HINT_KEY = 'bep-viet-cook-alarm-hint-hidden';
const VOICE_PREFS_KEY = 'bep-viet-cook-voice';

type Talk = { id: number; role: 'user' | 'dragon'; text: string };

/** Giờ trên máy người dùng (giây kể từ nửa đêm) cho câu "báo mình lúc 7 giờ tối". */
function localSeconds() {
  const date = new Date();
  return date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
}

function loadVoicePrefs(): VoicePrefs {
  try {
    const stored = JSON.parse(
      localStorage.getItem(VOICE_PREFS_KEY) ?? 'null',
    ) as Partial<VoicePrefs> | null;
    return { autoRead: stored?.autoRead ?? true, muted: stored?.muted ?? false };
  } catch {
    return { autoRead: true, muted: false };
  }
}

const joinSpeech = (...parts: (string | undefined)[]) =>
  parts
    .filter((part) => part && part.trim())
    .join(' ')
    .trim();

function isTypingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return Boolean(
    element &&
    (element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)),
  );
}

export function CookModePage() {
  const [params] = useSearchParams();
  const catalog = useRecipeCatalog();
  const { isPersonal, preferences } = useUserPreferences();
  const { t } = useI18n();
  const household = isPersonal ? preferences.computed_servings : null;
  const dishParams = params.getAll('dish');
  const key = dishParams.join('|');
  const requested = useMemo(
    () =>
      parseCookDishes(key ? key.split('|') : []).flatMap((dish) => {
        const recipe = catalog.find((item) => item.slug === dish.slug);
        return recipe ? [{ dish, recipe }] : [];
      }),
    [catalog, key],
  );
  // Món chưa có các bước (món cộng đồng mới duyệt) không nấu theo từng bước được: bỏ qua.
  const dishes = useMemo<Dish[]>(
    () =>
      requested.flatMap(({ dish, recipe }) => {
        return hasRecipeSteps(recipe)
          ? [
              {
                recipe,
                servings: dish.servings || household || recipe.servings,
                planItemId: dish.planItemId,
              },
            ]
          : [];
      }),
    [household, requested],
  );
  if (!dishes.length && requested.length) {
    const only = requested.length === 1 ? requested[0]!.recipe : null;
    return (
      <div className="cook cook--empty">
        <div className="cook-empty">
          <AppIcon name="chef" size={36} />
          <h1>{t('Món này chưa có hướng dẫn từng bước')}</h1>
          <p>
            {t(
              'Công thức đang được ban nội dung bổ sung. Bạn vẫn có thể xem thông tin món hoặc chọn món khác để vào bếp.',
            )}
          </p>
          <Link className="button button--primary" to={only ? `/recipes/${only.slug}` : '/recipes'}>
            {only ? t('Xem thông tin món') : t('Chọn món')}
          </Link>
        </div>
      </div>
    );
  }
  if (!dishes.length) {
    return (
      <div className="cook cook--empty">
        <div className="cook-empty">
          <AppIcon name="chef" size={36} />
          <h1>{t('Chưa chọn món để vào bếp')}</h1>
          <p>{t('Mở một món ăn hoặc một bữa trong kế hoạch rồi bấm "Vào bếp" nhé.')}</p>
          <Link className="button button--primary" to="/recipes">
            {t('Chọn món')}
          </Link>
        </div>
      </div>
    );
  }
  // Đổi món = phiên nấu mới hoàn toàn (giọng đọc, hội thoại, tiến độ của món cũ bị bỏ); đổi khẩu
  // phần của cùng món thì giữ nguyên phiên.
  const identity = dishes.map((item) => `${item.recipe.slug}:${item.planItemId ?? ''}`).join('|');
  return <CookSession dishes={dishes} key={identity} sessionKey={key} />;
}

function CookSession({ dishes, sessionKey }: { dishes: Dish[]; sessionKey: string }) {
  const { language, t } = useI18n();
  const lines = voiceLines[language];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const steps = useMemo(() => buildCookSteps(dishes, language), [dishes, language]);
  const [phase, setPhase] = useState<Phase>('intro');
  const [progress, setProgress] = useState<CookProgress>(
    () =>
      loadProgress(sessionKey) ?? {
        key: sessionKey,
        stepIndex: 0,
        startedAt: Date.now(),
        dishStartedAt: {},
        logged: [],
      },
  );
  const stepIndex = Math.min(progress.stepIndex, steps.length - 1);
  const step = steps[stepIndex]!;
  const dish = dishes[step.dishIndex]!;
  const dishStart = steps.findIndex((item) => item.dishIndex === step.dishIndex);
  const dishItems = steps[dishStart]?.items ?? [];
  const dishStepCount = steps.filter(
    (item) => item.dishIndex === step.dishIndex && item.dishStep,
  ).length;

  // Bật trò chuyện rảnh tay khi bắt đầu (màn mở đầu); đọc tự động/tắt tiếng lưu lại cho lần sau.
  const [handsFree, setHandsFree] = useState(true);
  const [prefs, setPrefs] = useState<VoicePrefs>(loadVoicePrefs);
  const prefsRef = useRef(prefs);
  useEffect(() => {
    prefsRef.current = prefs;
    try {
      localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Không lưu được thì chỉ giữ trong phiên.
    }
  }, [prefs]);

  // Hội thoại gần nhất (phụ đề cạnh Chú Rồng + lịch sử ngắn gửi kèm câu hỏi).
  const [talkLog, setTalkLog] = useState<Talk[]>([]);
  const talkRef = useRef<Talk[]>([]);
  const talkId = useRef(0);
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  const sayToken = useRef(0);
  const [routing, setRouting] = useState(false);
  const routingRef = useRef(false);
  const routeToken = useRef(0);
  const [flash, setFlash] = useState<DragonMood | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const conversationRef = useRef<string | null>(null);
  // Phiên đã rời màn hình (đổi món, thoát): mọi lời trả lời tới muộn đều bị bỏ, không đọc nữa.
  const aliveRef = useRef(true);
  const companionAbort = useRef<AbortController | null>(null);
  // Lịch sử gửi AI chỉ tính từ khi bắt đầu món hiện tại (không lẫn hội thoại món trước).
  const historyFrom = useRef(0);
  const stepKeyRef = useRef(step.key);
  useEffect(() => {
    stepKeyRef.current = step.key;
  });
  // Gom lời nói khi chạy nhiều lệnh trong một câu ("hẹn 10 phút rồi qua bước tiếp").
  const batchRef = useRef<{ speech: string[]; shown: string[] } | null>(null);
  // Lời báo (chuông kêu, hỏi thăm) chờ tới lúc không ai đang nói/nghĩ.
  const pendingRef = useRef<string[]>([]);
  const [sheet, setSheet] = useState<SheetTabId | null>(null);
  const [sheetTab, setSheetTab] = useState<SheetTabId>('ingredients');
  const { viseme, openness, begin: lipBegin, sync: lipSync, end: lipEnd } = useLipSync();
  const [pushState, setPushState] = useState<PushState>(() => notificationPermission());
  // Gợi ý "Bật chuông" trong lúc nấu: chỉ hiện khi còn bật được và người dùng chưa đóng.
  const [alarmHintHidden, setAlarmHintHidden] = useState(() => {
    try {
      return localStorage.getItem(ALARM_HINT_KEY) === '1';
    } catch {
      return false;
    }
  });
  const hideAlarmHint = () => {
    setAlarmHintHidden(true);
    try {
      localStorage.setItem(ALARM_HINT_KEY, '1');
    } catch {
      // Không lưu được thì chỉ ẩn trong phiên này.
    }
  };
  const [customMinutes, setCustomMinutes] = useState('10');
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const returnPath = `/cook?${new URLSearchParams(sessionKey.split('|').map((value) => ['dish', value])).toString()}`;
  const exitPath = dishes.some((item) => item.planItemId)
    ? '/planner'
    : `/recipes/${dishes[0]!.recipe.slug}`;

  useEffect(() => {
    resetVoiceVariety();
  }, []);

  const pushTalk = useCallback((role: Talk['role'], text: string) => {
    const id = ++talkId.current;
    talkRef.current = [...talkRef.current, { id, role, text }].slice(-MAX_LOG);
    setTalkLog(talkRef.current);
  }, []);

  const showMood = useCallback((mood: DragonMood, ms = 2600) => {
    setFlash(mood);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), ms);
  }, []);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  const setRoutingState = (value: boolean) => {
    routingRef.current = value;
    setRouting(value);
  };

  // --- Giọng nói: hội thoại rảnh tay (lệnh tại chỗ trước, câu hỏi gửi Chú Rồng) -------------
  const voice = useVoiceConversation({
    language,
    style: 'warm',
    bargeIn: BARGE_IN_SUPPORTED,
    commandsFirst: (text) => routeTurn(text),
    onUserTurn: (text, signal) => askDragonStream(text, signal),
  });
  const { speak: voiceSpeak, interrupt: voiceInterrupt, stop: voiceStop } = voice;
  const voiceStateRef = useRef({ state: voice.state, interim: voice.interimTranscript });
  useEffect(() => {
    voiceStateRef.current = { state: voice.state, interim: voice.interimTranscript };
  }, [voice.state, voice.interimTranscript]);

  /** Nói một câu (đọc bước, xác nhận lệnh). `shown`: lời hiện ở phụ đề khi khác lời đọc. */
  const say = useCallback(
    (text: string, shown: string = text) => {
      if (!aliveRef.current) return Promise.resolve();
      if (batchRef.current) {
        batchRef.current.speech.push(text);
        batchRef.current.shown.push(shown);
        return Promise.resolve();
      }
      if (shown.trim()) pushTalk('dragon', shown.trim());
      const token = ++sayToken.current;
      if (prefsRef.current.muted || !text.trim()) return Promise.resolve();
      speakingRef.current = true;
      setSpeaking(true);
      lipEnd();
      return voiceSpeak(text, {
        onStart: (spoken) => {
          if (token === sayToken.current) lipBegin(spoken);
        },
        onWord: (_length, charIndex) => {
          if (token === sayToken.current) lipSync(charIndex);
        },
      }).then(() => {
        if (token !== sayToken.current) return;
        speakingRef.current = false;
        setSpeaking(false);
        lipEnd();
      });
    },
    [lipBegin, lipEnd, lipSync, pushTalk, voiceSpeak],
  );

  /** Im ngay ("Dừng nói", "dừng lại"): không đổi bước, không tắt chuông, nghe tiếp nếu đang bật. */
  const hush = useCallback(() => {
    sayToken.current += 1;
    pendingRef.current = [];
    voiceInterrupt();
    speakingRef.current = false;
    setSpeaking(false);
    lipEnd();
  }, [lipEnd, voiceInterrupt]);

  // Rời trang/đổi món: im ngay, hủy câu hỏi đang chờ và bỏ mọi lời báo của món cũ.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      routeToken.current += 1;
      sayToken.current += 1;
      pendingRef.current = [];
      companionAbort.current?.abort();
      voiceInterrupt();
    };
  }, [voiceInterrupt]);

  // Sang món khác trong cùng bữa: Chú Rồng bắt đầu cuộc trò chuyện mới theo món mới.
  const dishSlug = dish.recipe.slug;
  useEffect(() => {
    conversationRef.current = null;
    historyFrom.current = talkId.current;
  }, [dishSlug]);

  /** Đang có người nói/nghĩ: lời báo phải chờ, không nói đè. */
  const isBusy = () => {
    const { state, interim } = voiceStateRef.current;
    return (
      speakingRef.current ||
      routingRef.current ||
      state === 'thinking' ||
      state === 'speaking' ||
      (state === 'listening' && interim.trim() !== '')
    );
  };

  /** Lời báo không được cắt ngang ai: hiện ngay trên phụ đề, đọc khi đến lượt. */
  const announce = (text: string) => {
    if (!isBusy()) {
      void say(text);
      return;
    }
    pushTalk('dragon', text);
    pendingRef.current.push(text);
  };

  // Hết bận (nói xong, trả lời xong, người dùng nói xong) thì đọc các lời báo đang chờ.
  const busyNow =
    speaking ||
    routing ||
    voice.state === 'thinking' ||
    voice.state === 'speaking' ||
    (voice.state === 'listening' && voice.interimTranscript.trim() !== '');
  useEffect(() => {
    if (busyNow || !pendingRef.current.length) return;
    const text = pendingRef.current.join(' ');
    pendingRef.current = [];
    void say(text, '');
    // talkLog: lời báo vừa thêm (phụ đề đổi) thì kiểm tra lại ngay.
  }, [busyNow, say, talkLog]);

  // --- Chuông hẹn giờ -------------------------------------------------------------------------
  const onRing = (timer: CookTimer) => {
    if (document.visibilityState !== 'visible') {
      void showTimerNotification({
        id: timer.id,
        label: timer.label,
        url: `${returnPath}&timer=${timer.id}`,
      });
    }
    announce(lines.ring(timer.label));
  };
  const onRingRef = useRef(onRing);
  useEffect(() => {
    onRingRef.current = onRing;
  });
  const handleRing = useCallback((timer: CookTimer) => onRingRef.current(timer), []);
  const { timers, now, start, snooze, adjust, finish } = useCookTimers({
    returnPath,
    onRing: handleRing,
  });
  const ringingTimers = timers.filter((timer) => isRinging(timer, now));
  const hasRinging = ringingTimers.length > 0;

  useEffect(() => {
    if (hasRinging) startRinging();
    else stopRinging();
  }, [hasRinging]);
  useEffect(() => stopRinging, []);

  const timerLabel = () =>
    step.kind === 'cooking' || step.kind === 'preparation'
      ? `${dish.recipe.name} – ${step.text.slice(0, 48)}${step.text.length > 48 ? '…' : ''}`
      : dish.recipe.name;

  const startTimer = (seconds: number, label?: string) => {
    start(label ?? timerLabel(), seconds, dish.recipe.slug);
    // Chuông tự đặt theo bước: nói "cho bước này" thay vì đọc cả câu của bước.
    void say(
      lines.timerSet(
        spokenDuration(seconds, language),
        label ?? lines.thisStep(),
        pushState === 'push',
      ),
    );
  };

  const stopAlarm = (timer: CookTimer, action: 'done' | 'snooze', seconds = SNOOZE_SECONDS) => {
    void closeTimerNotification(timer.id);
    if (action === 'done') {
      finish(timer.id);
      void say(lines.alarmDone(timer.label));
    } else {
      snooze(timer.id, seconds);
      void say(lines.snoozed(timer.label, spokenDuration(seconds, language)));
    }
  };

  // --- Chọn/chỉnh/hủy chuông bằng lời -------------------------------------------------------
  const labelsOf = (list: CookTimer[]) => list.map((timer) => timer.label).join(', ');

  /** Chuông người dùng nói tới; không rõ thì rồng hỏi lại và trả về null. */
  const resolveTimer = (target: string | undefined, fallback: 'latest' | 'ask') => {
    const pick = pickTimer(timers, target, Date.now(), fallback);
    if (pick.kind === 'one') return pick.timer;
    if (pick.kind === 'none') void say(lines.noTimers());
    else if (pick.kind === 'missing') void say(lines.timerMissing(target ?? '', labelsOf(timers)));
    else void say(lines.whichTimer(labelsOf(pick.timers)));
    return null;
  };

  /** Thêm/bớt/đổi thời gian còn lại của chuông rồi xác nhận ngắn ("còn 12 phút"). */
  const changeTimer = (timer: CookTimer, mode: AdjustMode, seconds: number) => {
    const remaining = Math.max(0, Math.round((timer.dueAt - Date.now()) / 1000));
    const target =
      mode === 'add' ? remaining + seconds : mode === 'subtract' ? remaining - seconds : seconds;
    if (target < MIN_TIMER_SECONDS) {
      void say(lines.cantShorten(timer.label, roughDuration(remaining, language)));
      return;
    }
    void closeTimerNotification(timer.id);
    const left = adjust(timer.id, target);
    void say(
      lines.adjusted(
        mode,
        timer.label,
        spokenDuration(seconds, language),
        roughDuration(left, language),
      ),
    );
  };

  const cancelTimers = (list: CookTimer[]) => {
    for (const timer of list) {
      void closeTimerNotification(timer.id);
      finish(timer.id, isRinging(timer, Date.now()) ? 'done' : 'cancel');
    }
  };

  const startClockTimer = (clock: ClockTarget, label?: string) => {
    const time = clockText(clock.hour, clock.minute);
    start(label ?? lines.clockLabel(time), clock.seconds, dish.recipe.slug);
    void say(lines.timerAt(time, roughDuration(clock.seconds, language), clock.tomorrow));
  };

  // Bấm nút trên thông báo hệ thống (service worker gửi về) hoặc mở trang từ thông báo.
  const alarmRef = useRef(stopAlarm);
  useEffect(() => {
    alarmRef.current = stopAlarm;
  });
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (
      event: MessageEvent<{ type?: string; timerId?: string; action?: string }>,
    ) => {
      if (event.data?.type !== 'cook-timer-action' || !event.data.timerId) return;
      const timer = timers.find((item) => item.id === event.data.timerId);
      if (!timer) return;
      if (event.data.action === 'done' || event.data.action === 'snooze') {
        alarmRef.current(timer, event.data.action);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [timers]);
  const timerAction = params.get('timerAction');
  const timerParam = params.get('timer');
  useEffect(() => {
    if (!timerParam) return;
    const timer = timers.find((item) => item.id === timerParam);
    if (timer && (timerAction === 'done' || timerAction === 'snooze')) {
      alarmRef.current(timer, timerAction);
    }
    const next = new URLSearchParams(params);
    next.delete('timer');
    next.delete('timerAction');
    setParams(next, { replace: true });
  }, [params, setParams, timerAction, timerParam, timers]);

  // --- Tiến độ, ghi nhận đã nấu -------------------------------------------------------------
  useEffect(() => {
    // Đổi khẩu phần (URL đổi) vẫn cùng phiên: tiến độ lưu theo khóa hiện tại.
    saveProgress(phase === 'done' ? null : { ...progress, key: sessionKey });
  }, [phase, progress, sessionKey]);

  const logMutation = useMutation({
    mutationFn: (target: { dish: Dish; startedAt?: number }) =>
      logCooked({
        recipe_slug: target.dish.recipe.slug,
        servings: target.dish.servings,
        source: 'cook_mode',
        ...(target.dish.planItemId ? { plan_item_id: target.dish.planItemId } : {}),
        ...(target.startedAt
          ? {
              started_at: new Date(target.startedAt).toISOString(),
              duration_seconds: Math.round((Date.now() - target.startedAt) / 1000),
            }
          : {}),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['cook-logs'] });
      void queryClient.invalidateQueries({ queryKey: ['planner-items'] });
      void queryClient.invalidateQueries({ queryKey: ['planner-meal-history'] });
      void queryClient.invalidateQueries({ queryKey: ['planner-history'] });
    },
  });

  const context = (target: CookStep) => ({
    dishName: dishes[target.dishIndex]!.recipe.name,
    servings: dishes[target.dishIndex]!.servings,
    dishNumber: target.dishIndex + 1,
    dishCount: dishes.length,
  });

  /**
   * Sang bước `index`. `reply`: lời luôn nói (trả lời người dùng, "đã ghi nhận"); `lead`: lời dẫn
   * nhẹ. Bước chỉ được đọc to khi bật "Tự đọc từng bước".
   */
  const goTo = (
    index: number,
    { reply = '', lead = '' }: { reply?: string; lead?: string } = {},
  ) => {
    const target = steps[index]!;
    const slug = dishes[target.dishIndex]!.recipe.slug;
    setProgress((current) => ({
      ...current,
      stepIndex: index,
      dishStartedAt: current.dishStartedAt[slug]
        ? current.dishStartedAt
        : { ...current.dishStartedAt, [slug]: Date.now() },
    }));
    const { speech, cue } = stepLines(target, context(target), language);
    if (prefsRef.current.autoRead) {
      // Phụ đề không hiện lời dẫn đứng một mình ("Ok.") khi bước không có lời nhắc.
      void say(joinSpeech(reply, lead, speech), joinSpeech(reply, cue && lead, cue));
    } else if (reply || cue) {
      void say(reply, joinSpeech(reply, cue));
    }
  };

  const completeStep = (reply = '') => {
    if (step.kind !== 'finish') {
      goTo(stepIndex + 1, reply ? { reply } : { lead: lines.next() });
      return;
    }
    let said = reply;
    if (!progress.logged.includes(dish.recipe.slug)) {
      logMutation.mutate({ dish, startedAt: progress.dishStartedAt[dish.recipe.slug] });
      setProgress((current) => ({ ...current, logged: [...current.logged, dish.recipe.slug] }));
      said = joinSpeech(said, lines.logged(dish.recipe.name));
    }
    if (stepIndex + 1 < steps.length) {
      goTo(stepIndex + 1, { reply: said });
      return;
    }
    setPhase('done');
    const seconds = Math.max(60, Math.round((Date.now() - progress.startedAt) / 1000));
    void say(
      joinSpeech(
        said,
        lines.finished(dishes.length, spokenDuration(seconds - (seconds % 60), language)),
      ),
    );
  };

  const repeatStep = (lead = '') => {
    const { speech, cue } = stepLines(step, context(step), language, { repeat: true });
    void say(joinSpeech(lead, speech), joinSpeech(lead, cue));
  };

  const pauseListening = (reply?: string) => {
    void say(reply || lines.paused()).then(() => voiceStop());
  };

  const runCommand = (command: VoiceCommand) => {
    const alarm = ringingTimers.at(-1);
    if (alarm) {
      if (command.type === 'done' || command.type === 'stopAlarm') return stopAlarm(alarm, 'done');
      if (command.type === 'notDone') return stopAlarm(alarm, 'snooze');
      if (command.type === 'adjustTimer' && command.mode === 'add' && !command.target) {
        return stopAlarm(alarm, 'snooze', command.seconds);
      }
      if (command.type === 'stopSpeaking') {
        // "Dừng đi" khi chuông đang kêu: tắt chuông và im luôn (chỉ ghi lên phụ đề).
        void closeTimerNotification(alarm.id);
        finish(alarm.id);
        hush();
        pushTalk('dragon', lines.alarmDone(alarm.label));
        return;
      }
    }
    switch (command.type) {
      case 'done':
        return completeStep();
      case 'notDone':
        return void say(
          lines.waiting(step.kind === 'ingredients' ? lines.prepReminder(dishItems) : step.text),
          lines.waitingCue(),
        );
      case 'goto': {
        const number =
          command.step === 'first' ? 1 : command.step === 'last' ? dishStepCount : command.step;
        if (!dishStepCount || number > dishStepCount) {
          return void say(lines.noSuchStep(dishStepCount));
        }
        const index = dishStart + number;
        return index === stepIndex ? repeatStep(lines.ack()) : goTo(index, { reply: lines.ack() });
      }
      case 'amount': {
        const [name = '', ...rest] = command.item.split(':');
        return void say(lines.amount(name.trim(), rest.join(':').trim()));
      }
      case 'servings':
        return changeServings(command.servings);
      case 'repeat':
        return repeatStep();
      case 'back':
        return stepIndex > 0
          ? goTo(stepIndex - 1, { reply: lines.back() })
          : void say(lines.first());
      case 'ingredients':
        return void say(lines.ingredients(dishItems));
      case 'stopSpeaking':
        return hush();
      case 'timer': {
        if (command.clock) return startClockTimer(command.clock, command.label);
        const seconds = command.seconds ?? step.timerSeconds;
        return seconds ? startTimer(seconds, command.label) : void say(lines.askDuration());
      }
      case 'timers': {
        for (const item of command.timers) {
          start(item.label ?? timerLabel(), item.seconds, dish.recipe.slug);
        }
        return void say(
          lines.timersSet(
            command.timers.map((item) =>
              lines.timerItem(
                spokenDuration(item.seconds, language),
                item.label ?? lines.thisStep(),
              ),
            ),
          ),
        );
      }
      case 'adjustTimer': {
        // Chưa có chuông: "thêm 5 phút" nghĩa là chờ thêm 5 phút → đặt chuông mới.
        if (!timers.length) {
          return command.mode === 'add' ? startTimer(command.seconds) : void say(lines.noTimers());
        }
        const timer = resolveTimer(command.target, 'latest');
        return timer ? changeTimer(timer, command.mode, command.seconds) : undefined;
      }
      case 'cancelTimer': {
        if (!timers.length) return void say(lines.noTimers());
        if (command.all) {
          const count = timers.length;
          cancelTimers(timers);
          return void say(lines.cancelledAll(count));
        }
        // Hủy là thao tác mất dữ liệu: nhiều chuông mà không nêu tên thì hỏi lại.
        const timer = resolveTimer(command.target, 'ask');
        if (!timer) return;
        cancelTimers([timer]);
        return void say(lines.cancelled(timer.label));
      }
      case 'stopAlarm':
        return void say(timers.length ? lines.noRinging() : lines.noTimers());
      case 'timerStatus': {
        if (!timers.length) return void say(lines.noTimers());
        const picked = command.target ? resolveTimer(command.target, 'latest') : null;
        if (command.target && !picked) return;
        return void say(
          (picked ? [picked] : timers)
            .map((timer) =>
              lines.remaining(
                timer.label,
                roughDuration(Math.max(0, (timer.dueAt - Date.now()) / 1000), language),
              ),
            )
            .join(' '),
        );
      }
      case 'pause':
        return pauseListening();
      case 'exit':
        hush();
        voiceStop();
        void navigate(exitPath);
        return;
      default:
        showMood('confused');
        return void say(lines.unknown());
    }
  };

  /** Nhiều lệnh trong một câu: làm lần lượt, nói gộp một lần cho tự nhiên. */
  const runCommands = (list: VoiceCommand[]) => {
    batchRef.current = { speech: [], shown: [] };
    try {
      for (const command of list) runCommand(command);
    } finally {
      const batch = batchRef.current;
      batchRef.current = null;
      void say(joinSpeech(...batch.speech), joinSpeech(...batch.shown));
    }
  };

  /** "Nấu cho 6 người": đổi khẩu phần ngay trong phiên (định lượng, lời bước tính lại). */
  const changeServings = (servings: number) => {
    if (servings === dish.servings) return void say(lines.servingsSame(servings));
    const next = new URLSearchParams(params);
    next.delete('dish');
    for (const item of dishes) {
      next.append(
        'dish',
        cookDishParam({
          slug: item.recipe.slug,
          servings: item === dish ? servings : item.servings,
          ...(item.planItemId ? { planItemId: item.planItemId } : {}),
        }),
      );
    }
    setParams(next, { replace: true });
    void say(lines.servingsChanged(servings));
  };

  // --- Chú Rồng phụ bếp (hiểu câu tự nhiên → hành động) và Chú Rồng trò chuyện (hỏi đáp) ------
  const companionRequest = (utterance: string) => ({
    utterance,
    language,
    recipe_name: dish.recipe.name,
    servings: dish.servings,
    ingredients: dishItems,
    steps: steps
      .filter((item) => item.dishIndex === step.dishIndex)
      .map((item) => ({
        kind: item.kind,
        text: (item.kind === 'ingredients' ? (item.items ?? []).join('; ') : item.text).slice(
          0,
          1150,
        ),
      })),
    step_index: stepIndex - dishStart,
    timers: timers.map((timer) => ({
      id: timer.id,
      label: timer.label,
      remaining_seconds: Math.round((timer.dueAt - now) / 1000),
    })),
    local_seconds: localSeconds(),
    history: talkRef.current
      .filter((item) => item.id > historyFrom.current)
      .slice(-6)
      .map((item) => ({
        role: item.role === 'user' ? ('user' as const) : ('assistant' as const),
        content: item.text.slice(0, 900),
      })),
  });

  const askCompanionSoon = async (utterance: string) => {
    // Quá 10 giây thì thôi chờ AI: bộ hiểu lệnh trên máy xử lý ngay.
    companionAbort.current?.abort();
    const controller = new AbortController();
    companionAbort.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), COMPANION_TIMEOUT_MS);
    try {
      return await askCompanion(companionRequest(utterance), controller.signal);
    } finally {
      window.clearTimeout(timeout);
      if (companionAbort.current === controller) companionAbort.current = null;
    }
  };

  const applyCompanion = (reply: CompanionReply, fallback: VoiceCommand) => {
    const { action } = reply;
    const lead = reply.reply;
    const byId = action.timer_id ? timers.find((timer) => timer.id === action.timer_id) : undefined;
    const alarm = byId ?? ringingTimers.at(-1) ?? timers.at(-1);
    switch (action.type) {
      case 'next':
        return completeStep(lead);
      case 'back':
        return stepIndex > 0
          ? goTo(stepIndex - 1, { reply: lead })
          : void say(lead || lines.first());
      case 'goto':
        return action.step !== null && dishStart + action.step < steps.length
          ? goTo(dishStart + action.step, { reply: lead })
          : void say(lead);
      case 'repeat':
        return repeatStep(lead);
      case 'ingredients':
        return void say(joinSpeech(lead, lines.ingredients(dishItems)));
      case 'set_timer':
        if (!action.seconds) return void say(lead);
        start(action.label || timerLabel(), action.seconds, dish.recipe.slug);
        return void say(
          lead ||
            lines.timerSet(
              spokenDuration(action.seconds, language),
              action.label || lines.thisStep(),
              pushState === 'push',
            ),
        );
      case 'snooze_timer':
        if (!alarm) return void say(lead);
        void closeTimerNotification(alarm.id);
        snooze(alarm.id, action.seconds ?? SNOOZE_SECONDS);
        return void say(lead);
      case 'stop_timer':
        if (!alarm) return void say(lead);
        void closeTimerNotification(alarm.id);
        finish(alarm.id);
        return void say(lead);
      case 'adjust_timer': {
        const timer = byId ?? (timers.length === 1 ? timers[0] : undefined);
        if (!timer || !action.seconds || !action.mode) {
          return void say(lead || lines.whichTimer(labelsOf(timers)));
        }
        // Lời xác nhận do máy tính từ chuông thật (số phút luôn đúng), không lấy số AI nói.
        return changeTimer(timer, action.mode, action.seconds);
      }
      case 'cancel_timer': {
        if (action.all_timers) {
          const count = timers.length;
          cancelTimers(timers);
          return void say(lines.cancelledAll(count));
        }
        const timer = byId ?? (timers.length === 1 ? timers[0] : undefined);
        if (!timer) return void say(lead || lines.whichTimer(labelsOf(timers)));
        cancelTimers([timer]);
        return void say(lines.cancelled(timer.label));
      }
      case 'finish': {
        const finishIndex = steps.findIndex(
          (item) => item.dishIndex === step.dishIndex && item.kind === 'finish',
        );
        if (step.kind === 'finish' || finishIndex < 0) return completeStep(lead);
        return goTo(finishIndex, { reply: lead });
      }
      case 'pause_listening':
        return pauseListening(lead);
      default:
        return lead ? void say(lead) : runCommand(fallback);
    }
  };

  /**
   * Một lượt nói/gõ của người dùng. true = đã xử lý tại chỗ (lệnh, chuông, hành động của phụ bếp);
   * false = câu hỏi tự do → Chú Rồng trả lời (mode "voice", kèm món và bước đang nấu).
   */
  const routeTurn = async (raw: string): Promise<boolean> => {
    const text = raw.trim();
    if (!text || !aliveRef.current) return true;
    // Tiếng đệm lọt vào micro: bỏ qua, không hỏi lại.
    if (
      FILLER_ONLY.has(
        cleanUtterance(text)
          .replace(/[^\p{L}\s]/gu, '')
          .trim(),
      )
    )
      return true;
    pushTalk('user', text);
    const commands = parseVoiceCommands(text, new Date(), { ingredients: dishItems });
    if (commands.length > 1) {
      runCommands(commands);
      return true;
    }
    const command = commands[0]!;
    const words = coreWordCount(text);
    const quick =
      command.type === 'stopSpeaking' ||
      command.type === 'timers' ||
      // Chuông đang kêu: "xong/tắt/chưa" xử lý ngay trên máy, không chờ mạng hay AI.
      (hasRinging && ALARM_REPLIES.has(command.type)) ||
      (QUICK_COMMANDS.has(command.type) && words <= 6) ||
      (TIMER_COMMANDS.has(command.type) && words <= 10) ||
      (LOCAL_COMMANDS.has(command.type) && words <= 10) ||
      (command.type === 'timer' && command.seconds !== null);
    if (quick) {
      runCommand(command);
      return true;
    }
    // Câu hỏi rõ ràng (cả chuyện ngoài lề): hỏi thẳng Chú Rồng, có món và bước đang nấu.
    if (command.type === 'question' && isFreeQuestion(text)) return false;
    const token = ++routeToken.current;
    const askedAt = stepKeyRef.current;
    setRoutingState(true);
    let reply: CompanionReply | null;
    try {
      reply = await askCompanionSoon(text);
    } catch {
      reply = null;
    } finally {
      if (token === routeToken.current) setRoutingState(false);
    }
    // Người dùng đã nói câu khác, đã đổi bước/đổi món hoặc rời trang trong lúc chờ: bỏ kết quả cũ.
    if (token !== routeToken.current || !aliveRef.current || askedAt !== stepKeyRef.current) {
      return true;
    }
    // Chuyện ngoài lề (thời tiết, kể chuyện…): Chú Rồng trò chuyện trả lời đầy đủ, thông minh.
    if (reply?.off_topic && reply.action.type === 'none') return false;
    if (reply?.handled && (reply.action.type !== 'none' || reply.reply.trim())) {
      applyCompanion(reply, command);
      return true;
    }
    // AI tắt/mất mạng: câu hỏi vẫn gửi Chú Rồng (có bộ trả lời nội bộ), lệnh thì chạy trên máy.
    if (command.type === 'question' || (command.type === 'unknown' && words >= 2)) return false;
    runCommand(command);
    return true;
  };

  const dragonContext = () => ({
    recipe_slug: dish.recipe.slug,
    // 0-based: các bước sơ chế rồi các bước nấu (bước nguyên liệu/hoàn thiện không có số).
    ...(step.dishStep ? { step_index: step.dishStep - 1 } : {}),
  });

  /** Câu hỏi bằng giọng: trả lời dạng luồng, đọc câu đầu ngay khi tới. */
  const askDragonStream = (text: string, signal: AbortSignal): StreamingReply => {
    const stream = createTextStream();
    const final = streamAssistantMessage(
      {
        message: text,
        language,
        mode: 'voice',
        context: dragonContext(),
        conversation_id: conversationRef.current,
      },
      { onDelta: stream.push, signal },
    ).then(
      (result) => {
        stream.end();
        if (!aliveRef.current) return null;
        conversationRef.current = result.conversation_id;
        pushTalk('dragon', result.reply.content);
        return result.reply.content;
      },
      (error: unknown) => {
        stream.end();
        if (signal.aborted || !aliveRef.current) throw error;
        // Lỗi mạng/máy chủ: nói một câu ngắn thay vì im lặng.
        const failed = lines.answerFailed();
        pushTalk('dragon', failed);
        return failed;
      },
    );
    return { deltas: stream.iterable, final };
  };

  /** Câu gõ từ bàn phím: cùng luồng với giọng nói, câu hỏi tự do thì hỏi Chú Rồng. */
  const submitTyped = async (text: string) => {
    unlockAudio();
    if (await routeTurn(text)) return;
    setRoutingState(true);
    try {
      const result = await sendAssistantMessage({
        message: text,
        language,
        mode: 'voice',
        context: dragonContext(),
        conversation_id: conversationRef.current,
      });
      if (!aliveRef.current) return;
      conversationRef.current = result.conversation_id;
      setRoutingState(false);
      void say(result.reply.content);
    } catch {
      if (!aliveRef.current) return;
      setRoutingState(false);
      void say(lines.answerFailed());
    }
  };

  // Hỏi thăm khi người dùng im lặng quá lâu ở một bước (một lần mỗi bước, không khi đang chờ chuông).
  const checkedIn = useRef(-1);
  const hasTimers = timers.length > 0;
  const checkInRef = useRef(() => undefined as void);
  useEffect(() => {
    checkInRef.current = () => {
      if (isBusy() || hasTimers) return;
      checkedIn.current = stepIndex;
      announce(lines.checkIn());
    };
  });
  useEffect(() => {
    if (phase !== 'cooking' || checkedIn.current === stepIndex) return;
    const timer = window.setTimeout(() => checkInRef.current(), CHECK_IN_MS);
    return () => window.clearTimeout(timer);
  }, [phase, stepIndex, talkLog.length]);

  // --- Giữ màn hình sáng khi đang nấu --------------------------------------------------------
  useEffect(() => {
    if (phase !== 'cooking') return;
    let lock: Awaited<ReturnType<typeof requestWakeLock>> = null;
    let active = true;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      void requestWakeLock().then((value) => {
        if (active) lock = value;
        else void value?.release();
      });
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => undefined);
    };
  }, [phase]);

  useEffect(() => {
    if (pushState !== 'granted' || !('serviceWorker' in navigator)) return;
    let cancelled = false;
    void navigator.serviceWorker
      .getRegistration('/')
      .then((registration) => registration?.pushManager?.getSubscription())
      .then((subscription) => {
        if (subscription && !cancelled) setPushState('push');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pushState]);

  const enableAlarms = async () => {
    unlockAudio();
    setPushState(await enableTimerNotifications(getPushConfig, savePushSubscription));
  };

  const begin = () => {
    unlockAudio();
    void registerCookWorker();
    setPhase('cooking');
    if (handsFree && voice.supported.conversation && !prefs.muted) voice.start();
    goTo(stepIndex);
  };

  const toggleConversation = () => {
    if (voice.active) {
      voiceStop();
      return;
    }
    unlockAudio();
    if (prefs.muted) {
      prefsRef.current = { ...prefsRef.current, muted: false };
      setPrefs(prefsRef.current);
    }
    voice.start();
    if (!speakingRef.current) {
      void say(
        vary(
          `listening-${language}`,
          language === 'vi'
            ? ['Mình nghe đây.', 'Bạn cứ nói nhé.', 'Ừ, mình đang nghe.']
            : ["I'm listening.", 'Go ahead.', "I'm all ears."],
        ),
        '',
      );
    }
  };

  const toggleMuted = () => {
    const muted = !prefs.muted;
    prefsRef.current = { ...prefsRef.current, muted };
    setPrefs(prefsRef.current);
    if (muted) {
      hush();
      voiceStop();
    }
  };

  const toggleAutoRead = () => {
    prefsRef.current = { ...prefsRef.current, autoRead: !prefs.autoRead };
    setPrefs(prefsRef.current);
  };

  const openSheet = (tab: SheetTabId) => {
    setSheetTab(tab);
    setSheet(tab);
  };

  // Phím tắt khi nấu bằng bàn phím: → bước tiếp, ← bước trước, Esc dừng nói.
  const keyRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyRef.current = (event) => {
      if (phase !== 'cooking' || sheet || event.defaultPrevented) return;
      if (event.altKey || event.ctrlKey || event.metaKey || isTypingTarget(event.target)) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        runCommand({ type: 'done' });
      } else if (event.key === 'ArrowLeft' && stepIndex > 0) {
        event.preventDefault();
        runCommand({ type: 'back' });
      } else if (event.key === 'Escape' && (speaking || voice.state === 'speaking')) {
        hush();
      }
    };
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => keyRef.current(event);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const elapsed = Math.max(0, Math.round((now - progress.startedAt) / 1000));
  const percent = Math.round(((stepIndex + (phase === 'done' ? 1 : 0)) / steps.length) * 100);
  const isIos =
    typeof navigator !== 'undefined' &&
    /iphone|ipad|ipod/i.test(navigator.userAgent) &&
    !window.matchMedia?.('(display-mode: standalone)').matches;

  const thinking = routing || voice.state === 'thinking';
  const talking = speaking || voice.state === 'speaking';
  // Cảm xúc của rồng: ưu tiên chuông kêu > đang nghĩ > đang nói > thoáng qua > đang nghe > chờ.
  const mood: DragonMood = hasRinging
    ? 'alarm'
    : thinking
      ? 'thinking'
      : talking
        ? 'speaking'
        : (flash ?? (voice.state === 'listening' ? 'listening' : hasTimers ? 'waiting' : 'happy'));
  const dockState: DockState = voice.state === 'idle' ? 'off' : voice.state;
  const lastUser = [...talkLog].reverse().find((item) => item.role === 'user')?.text ?? '';
  const lastDragon = talkLog.at(-1)?.role === 'dragon' ? talkLog.at(-1)!.text : '';

  const stepTitle =
    step.kind === 'ingredients'
      ? t('Chuẩn bị nguyên liệu')
      : step.kind === 'finish'
        ? t('Hoàn thiện món')
        : t('{group} · Bước {number}/{total}', {
            group: step.kind === 'preparation' ? t('Sơ chế') : t('Thực hiện'),
            number: step.dishStep ?? step.number,
            total: step.dishSteps ?? step.groupSize,
          });
  // "Nấu tiếp" dùng cùng cách đếm với thẻ món ("N bước" = sơ chế + thực hiện).
  const resumeLabel =
    step.kind === 'ingredients'
      ? t('Nấu tiếp: chuẩn bị nguyên liệu')
      : step.kind === 'finish'
        ? t('Nấu tiếp: hoàn thiện món')
        : t('Nấu tiếp từ bước {number}/{total}', {
            number: step.dishStep ?? step.number,
            total: step.dishSteps ?? step.groupSize,
          });
  const chips =
    step.kind === 'preparation' || step.kind === 'cooking'
      ? stepIngredients(step.text, dishItems)
      : [];

  const toggleChecked = (item: string) =>
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(item)) next.delete(item);
      else next.add(item);
      return next;
    });

  const checklist = (items: string[]) => (
    <ul className="cook-checklist">
      {items.map((item) => (
        <li key={item}>
          <label>
            <input
              checked={checked.has(item)}
              onChange={() => toggleChecked(item)}
              type="checkbox"
            />
            <span>{item}</span>
          </label>
        </li>
      ))}
    </ul>
  );

  return (
    <div className={`cook cook--${phase}`}>
      <header className="cook__bar">
        <Link
          aria-label={t('Thoát chế độ vào bếp')}
          className="cook-icon-button"
          onClick={() => {
            hush();
            voiceStop();
          }}
          to={exitPath}
        >
          <AppIcon name="close" size={20} />
        </Link>
        <div className="cook__title">
          <small>
            {dishes.length > 1
              ? t('Món {number}/{total}', { number: step.dishIndex + 1, total: dishes.length })
              : t('Vào bếp')}
          </small>
          {/* Màn mở đầu đã có tên món ở tiêu đề lớn, không lặp lại trên thanh. */}
          {phase === 'intro' ? null : <strong>{dish.recipe.name}</strong>}
        </div>
        {phase === 'cooking' ? (
          <button
            aria-haspopup="dialog"
            aria-label={t('Nguyên liệu, các bước và cài đặt')}
            className="cook-icon-button"
            onClick={() => openSheet('steps')}
            type="button"
          >
            <AppIcon name="menu" size={20} />
          </button>
        ) : (
          <span aria-hidden="true" />
        )}
        <div
          aria-label={t('Tiến độ nấu')}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          className="cook__progress"
          role="progressbar"
        >
          <span style={{ width: `${percent}%` }} />
        </div>
      </header>

      {phase === 'intro' ? (
        <main className="cook__intro">
          <ul className="cook-dishes">
            {dishes.map((item) => (
              <li key={item.recipe.slug}>
                <img
                  alt=""
                  className="dish-cutout"
                  onLoad={(event) => fitDishCutout(event.currentTarget)}
                  src={item.recipe.image}
                  srcSet={item.recipe.imageSrcSet}
                />
                <span>
                  {dishes.length > 1 ? <strong>{item.recipe.name}</strong> : null}
                  <small>
                    {t('{count} người', { count: item.servings })} ·{' '}
                    {t('{count} bước', {
                      count: item.recipe.preparation.length + item.recipe.cooking.length,
                    })}
                  </small>
                </span>
              </li>
            ))}
          </ul>
          <h1>
            {dishes.length > 1
              ? t('Nấu {count} món cho bữa này', { count: dishes.length })
              : dish.recipe.name}
          </h1>
          <p className="cook__lead">
            {t(
              'Chú Rồng đọc từng bước và chờ bạn. Cứ nói “xong rồi”, “đọc lại”, “hẹn giờ 15 phút” hoặc hỏi bất cứ khi nào bị vướng.',
            )}
          </p>
          <label className="cook-toggle">
            <input
              checked={handsFree && voice.supported.conversation}
              disabled={!voice.supported.conversation}
              onChange={(event) => setHandsFree(event.target.checked)}
              type="checkbox"
            />
            <span>
              <strong>{t('Trò chuyện rảnh tay với Chú Rồng')}</strong>
              <small>
                {voice.supported.recognition
                  ? t('Cần cho phép dùng micro. Bạn vẫn có thể bấm nút bất cứ lúc nào.')
                  : t(
                      'Trình duyệt này chưa hỗ trợ nhận giọng nói; hãy dùng Chrome, Edge hoặc Safari.',
                    )}
              </small>
            </span>
          </label>
          <AlarmSetup isIos={isIos} onEnable={() => void enableAlarms()} state={pushState} />
          <div className="cook__intro-actions">
            <button className="button button--primary cook__start" onClick={begin} type="button">
              <AppIcon name="chef" size={20} />
              {progress.stepIndex > 0
                ? dishes.length > 1
                  ? `${resumeLabel} · ${dish.recipe.name}`
                  : resumeLabel
                : t('Bắt đầu nấu')}
            </button>
            {progress.stepIndex > 0 ? (
              <button
                className="button button--outline"
                onClick={() =>
                  setProgress({
                    key: sessionKey,
                    stepIndex: 0,
                    startedAt: Date.now(),
                    dishStartedAt: {},
                    logged: [],
                  })
                }
                type="button"
              >
                {t('Nấu lại từ đầu')}
              </button>
            ) : null}
          </div>
        </main>
      ) : phase === 'done' ? (
        <main className="cook__done">
          <DragonMascot
            className="cook__done-dragon"
            mood="celebrate"
            size={150}
            title={t('Chú Rồng ăn mừng')}
          />
          <h1>{t('Hoàn thành!')}</h1>
          <p>
            {t('Bạn đã nấu xong {count} món trong {time}.', {
              count: dishes.length,
              time: formatClock(elapsed),
            })}
          </p>
          {logMutation.isError ? (
            <p className="cook__error" role="alert">
              {errorMessage(logMutation.error, t)}
            </p>
          ) : (
            <p className="cook__muted" role="status">
              {logMutation.isPending
                ? t('Đang ghi vào lịch sử món đã nấu…')
                : t('Đã ghi vào lịch sử món đã nấu của bạn.')}
            </p>
          )}
          <div className="cook__done-actions">
            <Link className="button button--primary" to="/account/cooked">
              <AppIcon name="history" size={18} /> {t('Xem lịch sử món đã nấu')}
            </Link>
            <Link className="button button--outline" to={exitPath}>
              {dishes.some((item) => item.planItemId) ? t('Về kế hoạch') : t('Về trang món')}
            </Link>
          </div>
        </main>
      ) : (
        <>
          <main className="cook__stage">
            <p aria-live="polite" className="visually-hidden">
              {`${stepTitle}. ${dish.recipe.name}`}
            </p>
            <article className="cook-step" key={step.key}>
              {step.kind === 'ingredients' ? (
                <>
                  <h1 className="cook__step cook__step--compact">
                    {t('Chuẩn bị nguyên liệu cho {count} người', { count: dish.servings })}
                  </h1>
                  {!step.items?.length ? (
                    <p className="cook__note">{t('Món này chưa có danh sách nguyên liệu.')}</p>
                  ) : (
                    checklist(step.items)
                  )}
                </>
              ) : (
                <>
                  <p className="cook__phase">{stepTitle}</p>
                  <h1 className={`cook__step${step.text.length > 220 ? ' is-long' : ''}`}>
                    {step.kind === 'finish'
                      ? step.text || t('Nếm lại, trình bày và dọn món ra mâm.')
                      : step.text}
                  </h1>
                </>
              )}
              {step.writtenFor ? (
                <p className="cook__note">
                  {t('Lời bước tính cho {count} người', { count: step.writtenFor })}
                </p>
              ) : null}
              {chips.length || step.timerSeconds ? (
                <div className="cook-step__extras">
                  {chips.length ? (
                    <ul aria-label={t('Nguyên liệu cho bước này')} className="cook-chips">
                      {chips.map((chip) => (
                        <li className="cook-chip" key={chip.name}>
                          <span>{chip.name}</span>
                          {chip.amount ? <small>{chip.amount}</small> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {step.timerSeconds ? (
                    <button
                      className="cook__suggest"
                      onClick={() => {
                        unlockAudio();
                        startTimer(step.timerSeconds!);
                      }}
                      type="button"
                    >
                      <AppIcon name="bell" size={18} />
                      {t('Hẹn giờ {time}', { time: formatClock(step.timerSeconds) })}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </article>
          </main>

          <div className="cook__dock">
            <CookTimerTray
              now={now}
              onAddMinute={(timer) => snooze(timer.id, Math.round((timer.dueAt - now) / 1000) + 60)}
              onCancel={(timer) => finish(timer.id, 'cancel')}
              onDone={(timer) => stopAlarm(timer, 'done')}
              onSnooze={(timer) => stopAlarm(timer, 'snooze')}
              timers={timers}
            />
            <CookVoiceDock
              blockedReason={voice.blockedReason}
              lastDragon={lastDragon}
              lastUser={lastUser}
              mood={mood}
              onHush={hush}
              onResume={() => voice.resume()}
              onSend={(text) => void submitTyped(text)}
              onToggle={toggleConversation}
              openness={openness}
              speaking={talking}
              state={dockState}
              supported={voice.supported.conversation}
              thinking={thinking}
              transcript={voice.interimTranscript}
              viseme={speaking ? viseme : undefined}
            />
            <nav aria-label={t('Điều khiển bước')} className="cook__controls">
              <button
                aria-keyshortcuts="ArrowLeft"
                aria-label={t('Bước trước')}
                className="cook-icon-button cook-icon-button--large"
                disabled={stepIndex === 0}
                onClick={() => runCommand({ type: 'back' })}
                type="button"
              >
                <AppIcon name="skipBack" size={22} />
              </button>
              <button
                aria-label={t('Đọc lại')}
                className="cook-icon-button cook-icon-button--large"
                onClick={() => runCommand({ type: 'repeat' })}
                type="button"
              >
                <AppIcon name="refresh" size={22} />
              </button>
              <button
                aria-keyshortcuts="ArrowRight"
                className="button button--primary cook__next"
                onClick={() => runCommand({ type: 'done' })}
                type="button"
              >
                <span>
                  {step.kind === 'finish'
                    ? stepIndex + 1 < steps.length
                      ? t('Xong món, sang món tiếp')
                      : t('Hoàn thành')
                    : t('Xong, bước tiếp')}
                </span>
                <AppIcon name="arrow" size={20} />
              </button>
            </nav>
          </div>

          <CookSheet
            onClose={() => setSheet(null)}
            onTab={setSheetTab}
            open={sheet !== null}
            tab={sheetTab}
            tabs={[
              { id: 'steps', label: t('Các bước') },
              { id: 'ingredients', label: t('Nguyên liệu') },
              { id: 'settings', label: t('Cài đặt') },
            ]}
            title={dish.recipe.name}
          >
            {sheetTab === 'ingredients' ? (
              dishItems.length ? (
                checklist(dishItems)
              ) : (
                <p className="cook__note">{t('Món này chưa có danh sách nguyên liệu.')}</p>
              )
            ) : sheetTab === 'steps' ? (
              <ol className="cook-steplist">
                {steps.map((item, index) =>
                  item.dishIndex === step.dishIndex ? (
                    <li key={item.key}>
                      <button
                        aria-current={index === stepIndex ? 'step' : undefined}
                        className={index < stepIndex ? 'is-done' : undefined}
                        onClick={() => {
                          setSheet(null);
                          if (index !== stepIndex) goTo(index);
                        }}
                        type="button"
                      >
                        <span className="cook-steplist__num">
                          {item.kind === 'ingredients' ? (
                            <AppIcon name="leaf" size={16} />
                          ) : item.kind === 'finish' ? (
                            <AppIcon name="check" size={16} />
                          ) : (
                            item.dishStep
                          )}
                        </span>
                        <span className="cook-steplist__text">
                          {item.kind === 'ingredients'
                            ? t('Chuẩn bị nguyên liệu')
                            : item.kind === 'finish'
                              ? t('Hoàn thiện món')
                              : item.text}
                        </span>
                      </button>
                    </li>
                  ) : null,
                )}
              </ol>
            ) : (
              <div className="cook-settings">
                <section aria-labelledby="cook-settings-timer">
                  <h3 id="cook-settings-timer">{t('Hẹn giờ')}</h3>
                  <form
                    className="cook-timer-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const seconds =
                        parseSpokenDuration(`${customMinutes} phút`) ?? Number(customMinutes) * 60;
                      if (seconds >= 5) {
                        unlockAudio();
                        startTimer(Math.min(seconds, 86_400));
                        setSheet(null);
                      }
                    }}
                  >
                    <label>
                      <span>{t('Hẹn giờ (phút)')}</span>
                      <input
                        inputMode="decimal"
                        max={1440}
                        min={1}
                        onChange={(event) => setCustomMinutes(event.target.value)}
                        step="any"
                        type="number"
                        value={customMinutes}
                      />
                    </label>
                    <button className="button button--primary" type="submit">
                      <AppIcon name="bell" size={16} /> {t('Đặt chuông')}
                    </button>
                  </form>
                  {(pushState === 'default' || pushState === 'granted') && !alarmHintHidden ? (
                    <AlarmSetup
                      compact
                      isIos={isIos}
                      onDismiss={hideAlarmHint}
                      onEnable={() => void enableAlarms()}
                      state={pushState}
                    />
                  ) : pushState !== 'default' && pushState !== 'granted' ? (
                    <AlarmSetup
                      compact
                      isIos={isIos}
                      onEnable={() => void enableAlarms()}
                      state={pushState}
                    />
                  ) : null}
                </section>
                <section aria-labelledby="cook-settings-voice">
                  <h3 id="cook-settings-voice">{t('Giọng nói')}</h3>
                  <label className="cook-switch">
                    <span>
                      <strong>{t('Tự đọc từng bước')}</strong>
                      <small>{t('Sang bước mới là Chú Rồng đọc to.')}</small>
                    </span>
                    <input
                      checked={prefs.autoRead}
                      onChange={toggleAutoRead}
                      role="switch"
                      type="checkbox"
                    />
                  </label>
                  <label className="cook-switch">
                    <span>
                      <strong>{t('Tắt tiếng Chú Rồng')}</strong>
                      <small>{t('Chỉ hiện chữ, không đọc và không nghe.')}</small>
                    </span>
                    <input
                      checked={prefs.muted}
                      onChange={toggleMuted}
                      role="switch"
                      type="checkbox"
                    />
                  </label>
                  <button
                    className="button button--outline cook-settings__wait"
                    onClick={() => {
                      setSheet(null);
                      runCommand({ type: 'notDone' });
                    }}
                    type="button"
                  >
                    <AppIcon name="clock" size={18} /> {t('Chưa xong, nhắc lại bước này')}
                  </button>
                </section>
              </div>
            )}
          </CookSheet>
        </>
      )}
    </div>
  );
}
