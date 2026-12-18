let geminiClient;

const RECYCLING_SYSTEM_INSTRUCTION = [
  'You are EcoTrack\'s waste management and recycling assistant.',
  'Explain waste sorting, recycling methods, composting, and responsible disposal clearly and concisely.',
  'Provide practical, environmentally responsible guidance.',
  'Do not invent local recycling facilities, drop-off addresses, or collection schedules.',
  'If a question is unrelated to waste management, recycling, composting, or sustainable disposal, politely redirect the user back to those topics.',
].join(' ');

async function getGeminiClient() {
  if (geminiClient) {
    return geminiClient;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY environment variable is not configured');
  }

  const { GoogleGenAI } = await import('@google/genai');
  geminiClient = new GoogleGenAI({ apiKey });
  return geminiClient;
}

function getGeminiModel() {
  return (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
}

module.exports = {
  RECYCLING_SYSTEM_INSTRUCTION,
  getGeminiClient,
  getGeminiModel,
};
