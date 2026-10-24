'use strict';
// Explicit allowlist: never serialize process.env or payment/API secrets.
const { createHash } = require('node:crypto');
const modes = ['WORKOUT_V15_ROLLOUT_MODE', 'COACH_WEEKLY_REPORT_MODE', 'AUDIO_TRANSCRIPTION_MODE'];
const booleans = ['WORKOUT_V15_GLOBAL_AUTHORIZED', 'WORKOUT_V15_FALLBACK_TO_V12', 'COACH_WEEKLY_REPORT_GLOBAL_AUTHORIZED', 'AUDIO_TRANSCRIPTION_GLOBAL_AUTHORIZED'];
const lists = ['WORKOUT_V15_ALLOWED_USER_IDS', 'COACH_WEEKLY_REPORT_CANARY_USER_IDS', 'AUDIO_TRANSCRIPTION_CANARY_USER_IDS'];
const flags = {};
for (const key of modes) flags[key] = ['OFF','ALLOWLIST','CANARY','GLOBAL'].includes(process.env[key]) ? process.env[key] : process.env[key] ? 'UNRECOGNIZED' : 'UNSET';
for (const key of booleans) flags[key] = ['true','false'].includes(process.env[key]) ? process.env[key] : process.env[key] ? 'UNRECOGNIZED' : 'UNSET';
for (const key of lists) { const values = (process.env[key] || '').split(',').map((v) => v.trim()).filter(Boolean).sort(); flags[key] = { count: values.length, digest: createHash('sha256').update(values.join(',')).digest('hex').slice(0,12) }; }
for (const key of ['OPENAI_MODEL_TEXT','OPENAI_MODEL_AUDIO']) flags[key] = /^gpt-[a-zA-Z0-9_.-]+$/.test(process.env[key] || '') ? process.env[key] : process.env[key] ? 'SET_UNRECOGNIZED_MODEL' : 'UNSET';
process.stdout.write(JSON.stringify({ container: process.argv[2] || 'unspecified', configuration: flags }) + '\n');
