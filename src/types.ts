export interface IcosiaErrorBody {
  error?: {
    code?: string;
    type?: string;
    message?: string;
    request_id?: string;
  };
  event?: string;
  id?: string;
  code?: string;
  message?: string;
}

export class IcosiaApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly type: string;
  readonly requestId: string;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    type?: string;
    requestId?: string;
  }) {
    super(params.message);
    this.name = 'IcosiaApiError';
    this.status = params.status;
    this.code = params.code;
    this.type = params.type ?? 'api_error';
    this.requestId = params.requestId ?? '';
  }
}

export class IcosiaCommandError extends Error {
  readonly commandId: string;
  readonly code: string;

  constructor(commandId: string, code: string, message: string) {
    super(message);
    this.name = 'IcosiaCommandError';
    this.commandId = commandId;
    this.code = code;
  }
}

export type SessionState = 'queued' | 'starting' | 'live' | 'paused' | 'ended';
export type SessionQuality = '720p' | '1080p';
export type SessionProfile = 'buffered_timeline' | 'interactive_stream';
export type IdleMode = 'script_loop' | 'silent_listen';
export type AspectRatio = '9:16' | '16:9' | '1:1' | '3:4' | '4:3';
export type ConversationalState =
  | 'listening'
  | 'thinking'
  | 'warm'
  | 'empathetic'
  | 'excited'
  | 'calm'
  | 'idle';

export interface AvatarReference {
  id: string;
  label?: string;
  role?: string;
  is_primary?: boolean;
}

export interface AvatarKeyframe {
  id: string;
  label?: string;
  caption?: string;
  caption_zh?: string;
  pose_en?: string;
}

export interface AvatarProduct {
  id: string;
  label?: string;
  desc?: string;
}

export interface Avatar {
  id: string;
  name: string;
  label?: string;
  lang: string;
  subj?: string;
  setting?: string;
  desc?: string;
  aspect_ratio?: AspectRatio;
  builtin: boolean;
  visibility: string;
  status: string;
  references?: AvatarReference[];
  keyframes?: AvatarKeyframe[];
  products?: AvatarProduct[];
}

export interface OutputSpec {
  id?: string;
  type: 'rtmp' | 'livekit';
  url?: string;
  token?: string;
  identity?: string;
  data_channel?: boolean;
}

export interface Session {
  id: string;
  owner?: string;
  state: SessionState;
  avatar?: string;
  res?: string;
  max_quality: SessionQuality;
  queue_position?: number;
  estimated_wait_s?: number;
  stream_token?: string;
  play_url?: string;
  play_url_low?: string;
  idle_timeout_s?: number;
  max_duration_s?: number;
  live_seconds?: number;
  paused_seconds?: number;
  total_seconds?: number;
  created_at?: string;
  started_at?: string;
}

export interface SessionStartEvent {
  event: 'session.start';
  id?: string;
  avatar?: string;
  references?: Array<{ role: 'identity'; asset: string }>;
  aspect_ratio?: AspectRatio;
  profile?: SessionProfile;
  idle_mode?: IdleMode;
  scene_prompt?: string;
  outputs?: OutputSpec[];
}

export interface PerformSpec {
  presets?: string[];
  text?: string;
  item?: string;
}

export interface DriveSpeechTextEvent {
  event: 'drive.speech.text';
  id: string;
  text: string;
  lang?: string;
  label?: string;
  when?: 'queue' | 'now';
  drop_pending?: boolean;
  perform?: PerformSpec;
}

export interface DriveSpeechAudioStartEvent {
  event: 'drive.speech.audio.start';
  id: string;
  text?: string;
  label?: string;
  when?: 'queue' | 'now';
  drop_pending?: boolean;
  perform?: PerformSpec;
}

export interface DriveSpeechTranscriptEvent {
  event: 'drive.speech.transcript';
  id?: string;
  text: string;
}

export interface DriveSpeechAudioEndEvent {
  event: 'drive.speech.audio.end';
  id?: string;
}

export interface DriveSpeechAudioClearEvent {
  event: 'drive.speech.audio.clear';
  id: string;
}

export interface IntervenePerformEvent {
  event: 'intervene.perform';
  id: string;
  presets?: string[];
  text?: string;
  script?: Array<{ duration_s: number; text: string }>;
  duration_s?: number;
  item?: string;
  hold_windows?: number;
  hold_until_reset?: boolean;
  pin?: { end?: { keyframe: string } };
  when?: 'queue' | 'now';
  drop_pending?: boolean;
  chunking?: 'auto' | 'stream' | 'whole';
  camera?: 'locked' | 'free';
  prepared?: string;
  bypass_rewrite?: boolean;
}

export interface InterveneStateEvent {
  event: 'intervene.state';
  id: string;
  state: ConversationalState;
  cue?: string;
  intensity?: 'normal' | 'subtle';
  camera?: 'locked' | 'free';
}

export interface InterveneInterruptEvent {
  event: 'intervene.interrupt';
  id: string;
  mode?: 'hard' | 'soft';
  fade_ms?: number;
  drop_pending?: boolean;
}

export interface AnchorSetEvent {
  event: 'anchor.set';
  id: string;
  state: { keyframe?: string; item?: string };
  camera?: 'locked' | 'free';
}

export interface AnchorResetEvent {
  event: 'anchor.reset';
  id: string;
}

export interface SessionEndEvent {
  event: 'session.end';
  id?: string;
}

export type ControlClientEvent =
  | SessionStartEvent
  | SessionEndEvent
  | DriveSpeechTextEvent
  | DriveSpeechAudioStartEvent
  | DriveSpeechTranscriptEvent
  | DriveSpeechAudioEndEvent
  | DriveSpeechAudioClearEvent
  | IntervenePerformEvent
  | InterveneStateEvent
  | InterveneInterruptEvent
  | AnchorSetEvent
  | AnchorResetEvent;

export interface SessionReadyEvent {
  event: 'session.ready';
  world: string;
  profile: SessionProfile;
  idle_mode: IdleMode;
  avatar: string;
  resolution: string;
  output?: string;
  fps?: number;
  playhead_s?: number;
  cut_insert?: boolean;
  rtc?: Record<string, unknown>;
}

export interface CommandAcceptedEvent {
  event: 'command.accepted';
  id: string;
  duplicate?: boolean;
  seq?: number;
  seqs?: number[];
  windows?: number;
  stream_id?: string;
  dropped_windows?: number;
  effective?: string;
  [key: string]: unknown;
}

export interface CommandRejectedEvent {
  event: 'command.rejected';
  id: string;
  code: string;
  message: string;
}

export interface CommandOnAirEvent {
  event: 'command.on_air';
  id: string;
  stream_s: number;
  latency_s?: number;
}

export interface CommandDoneEvent {
  event: 'command.done';
  id: string;
  success: boolean;
  stream_s?: number;
  interrupted?: boolean;
  code?: string;
  message?: string;
}

export interface ServerErrorEvent {
  event: 'error';
  id?: string;
  code: string;
  message: string;
}

export interface ServerEvent {
  event: string;
  id?: string;
  [key: string]: unknown;
}
