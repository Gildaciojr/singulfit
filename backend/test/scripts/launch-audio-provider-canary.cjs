'use strict';
// Opt-in live provider check: at most one synthetic TTS request and one
// transcription, no retries, no database, no WhatsApp and no customer data.
const { ConfigService } = require('@nestjs/config');
const { randomUUID } = require('node:crypto');
const { AudioTranscriptionGateway } = require(process.cwd() + '/dist/audio/audio-transcription.gateway.js');
async function main() {
  if (process.env.SINGULFIT_AUDIO_CANARY_AUTHORIZED !== 'SYNTHETIC_ONLY') throw new Error('AUDIO_CANARY_GUARD');
  const text = 'Olá. Quero um treino em casa. Tenho vinte minutos e dois halteres.';
  const model = 'gpt-4o-mini-transcribe-2025-12-15';
  const config = new ConfigService({ OPENAI_MODEL_AUDIO: model, AUDIO_TRANSCRIPTION_PROVIDER: 'OPENAI' });
  const gateway = new AudioTranscriptionGateway(config);
  gateway.configuration();
  if (text.length > 100) throw new Error('AUDIO_CANARY_SIZE');
  const started = Date.now();
  const speech = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'coral', input: text, instructions: 'Leia apenas o texto, uma vez, em português do Brasil, sem acrescentar nada.', response_format: 'wav' }),
    signal: AbortSignal.timeout(30000),
  });
  if (!speech.ok) throw new Error(`SYNTHETIC_TTS_HTTP_${speech.status}`);
  const content = Buffer.from(await speech.arrayBuffer());
  if (content.length < 44 || content.length > 600000 || content.toString('ascii', 0, 4) !== 'RIFF' || content.toString('ascii', 8, 12) !== 'WAVE') throw new Error('AUDIO_CANARY_WAV_LIMIT');
  const result = await gateway.transcribe({ content, mimeType: 'audio/wav', filename: 'synthetic-portuguese.wav', requestId: randomUUID() });
  const normalized = result.outputText.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const passed = ['treino', 'casa', 'minutos', 'halteres'].every((word) => normalized.includes(word));
  const report = { fixture: 'AI_GENERATED_SYNTHETIC_PT_BR', providerCalls: 2, model: result.model, passed, elapsedMs: Date.now() - started, sourceText: text, transcript: result.outputText, audioBytes: content.length, inputTokens: result.promptTokens, outputTokens: result.completionTokens, totalTokens: result.totalTokens, transcriptionEstimatedUsd: (result.promptTokens * 1.25 + result.completionTokens * 5) / 1000000, ttsBilling: 'separate; exact usage not returned by this endpoint', responseId: result.responseId };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!passed) process.exitCode = 2;
}
main().catch((error) => { const reason = typeof error?.code === 'string' ? error.code : typeof error?.message === 'string' && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'AUDIO_CANARY_FAILED'; process.stderr.write(reason + ': no automatic retry.\n'); process.exitCode = 1; });
