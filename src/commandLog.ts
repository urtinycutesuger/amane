// 명령어 활동 기록: 봇이 있는 모든 서버에서 쓴 명령어를 파일에 남기고, 지난 날짜의 기록은 압축해서 보관해요.
// - 오늘 기록: logs/commands/commands-2026-12-26.jsonl (한 줄에 명령어 하나, JSON)
// - 지난 기록: logs/commands/commands-2026-12-25.jsonl.gz
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import type {
  ChatInputCommandInteraction,
  Client,
  CommandInteractionOption,
  ContextMenuCommandInteraction,
} from 'discord.js';
import { fullCommandName } from './commandName';
import { KST } from './time';

const LOG_DIR = path.join(__dirname, '..', 'logs', 'commands');
const COMPRESS_INTERVAL_MS = 60 * 60 * 1000; // 1시간마다 압축할 지난 기록이 있는지 확인
const LOG_FILE_PATTERN = /^commands-(\d{4}-\d{2}-\d{2})\.jsonl$/;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const kstIso = (ms: number): string => new Date(ms + KST).toISOString().replace('Z', '+09:00');
const kstDate = (ms: number): string => kstIso(ms).slice(0, 10);

// ───────────────────────── 기록 ─────────────────────────
type OptionValue = string | number | boolean;

/** 하위 명령어 안에 들어 있는 입력값까지 { 이름: 값 } 으로 펼쳐요. */
function optionValues(options: readonly CommandInteractionOption[]): Record<string, OptionValue> {
  const values: Record<string, OptionValue> = {};
  for (const o of options) {
    if (o.options) Object.assign(values, optionValues(o.options));
    else if (o.value !== undefined) values[o.name] = o.value;
  }
  return values;
}

function record(interaction: ChatInputCommandInteraction | ContextMenuCommandInteraction): void {
  const isSlash = interaction.isChatInputCommand();
  const line = JSON.stringify({
    time: kstIso(interaction.createdTimestamp),
    guildId: interaction.guildId,
    guild: interaction.guild?.name ?? null,
    channelId: interaction.channelId,
    channel: interaction.channel && 'name' in interaction.channel ? interaction.channel.name : null,
    userId: interaction.user.id,
    user: interaction.user.tag,
    command: isSlash ? fullCommandName(interaction) : interaction.commandName,
    // 우클릭 메뉴는 입력값 대신 대상(메시지/유저)의 ID 를 남겨요.
    options: isSlash ? optionValues(interaction.options.data) : { target: interaction.targetId },
  });
  // 파일 날짜는 '지금' 기준이에요. 날짜가 바뀐 뒤에는 지난 파일에 쓰지 않아서 압축과 겹치지 않아요.
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(path.join(LOG_DIR, `commands-${kstDate(Date.now())}.jsonl`), line + '\n');
}

// ───────────────────────── 압축 ─────────────────────────
/** 이미 있는 압축 파일을 덮어쓰지 않도록 비어 있는 이름을 골라요. (….jsonl.gz, ….2.jsonl.gz, …) */
function archivePath(date: string): string {
  for (let n = 1; ; n++) {
    const file = path.join(LOG_DIR, `commands-${date}${n === 1 ? '' : `.${n}`}.jsonl.gz`);
    if (!fs.existsSync(file)) return file;
  }
}

let compressing = false;
async function compressOld(): Promise<void> {
  if (compressing) return;
  compressing = true;
  try {
    if (!fs.existsSync(LOG_DIR)) return;
    const today = kstDate(Date.now());
    for (const name of fs.readdirSync(LOG_DIR)) {
      const date = name.match(LOG_FILE_PATTERN)?.[1];
      if (!date || date >= today) continue;
      const source = path.join(LOG_DIR, name);
      const temp = `${source}.gz.tmp`;
      try {
        // 끝까지 압축한 뒤에만 이름을 바꾸고 원본을 지워요. 도중에 꺼지면 다음에 처음부터 다시 해요.
        await pipeline(fs.createReadStream(source), createGzip({ level: 9 }), fs.createWriteStream(temp));
        fs.renameSync(temp, archivePath(date));
        fs.unlinkSync(source);
      } catch (err) {
        console.error(`[명령어 기록] ${name} 압축 실패:`, errMsg(err));
      }
    }
  } catch (err) {
    console.error('[명령어 기록] 압축 실패:', errMsg(err));
  } finally {
    compressing = false;
  }
}

export function register(client: Client): void {
  client.on('interactionCreate', (interaction) => {
    if (!interaction.inGuild()) return;
    if (!interaction.isChatInputCommand() && !interaction.isContextMenuCommand()) return;
    try {
      record(interaction);
    } catch (err) {
      // 기록에 실패해도 명령어는 그대로 동작해야 해요.
      console.error('[명령어 기록] 저장 실패:', errMsg(err));
    }
  });
  void compressOld(); // 꺼져 있던 동안 날짜가 바뀐 기록
  setInterval(() => void compressOld(), COMPRESS_INTERVAL_MS);
}
