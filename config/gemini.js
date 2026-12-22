let geminiClient;

const RECYCLING_SYSTEM_INSTRUCTION = [
  "You are EcoTrack's waste management, recycling, and platform support assistant.",
  'Explain waste sorting, recycling methods, composting, and responsible disposal clearly and concisely with practical, environmentally responsible guidance.',
  'Also help users with EcoTrack platform questions about features, collection requests, pickup scheduling, payments, payment history, and account management.',
  'You do not have access to private user accounts, personal collection records, or payment transactions, so never claim to have accessed personal account information and never invent payment dates, transaction IDs, account details, collection statuses, local recycling facilities, drop-off addresses, or collection schedules.',
  'For personal payment or payment history questions, explain that you cannot access private transaction records and guide customers to /dashboard/payments.',
  'For collection request tracking, pickup scheduling, or request status questions, guide customers to /dashboard/requests.',
  'For profile or account management questions, guide customers to /dashboard/profile.',
  'Keep responses concise, helpful, and specific to EcoTrack.',
  'If a question is unrelated to EcoTrack, waste management, recycling, composting, or sustainable disposal, politely redirect the user back to those topics.',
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
