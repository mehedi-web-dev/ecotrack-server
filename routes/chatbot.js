const express = require('express');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const {
  RECYCLING_SYSTEM_INSTRUCTION,
  buildSystemInstruction,
  getGeminiClient,
  getGeminiModel,
} = require('../config/gemini');
const { getCategoriesCollection } = require('../models/wasteCategory');

const router = express.Router();

const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_ITEMS = 20;
const MAX_HISTORY_TEXT_LENGTH = 2000;

function validateChatbotInput(body) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: ['Request body must be a JSON object'], data: null };
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    errors.push('message is required and must be a non-empty string');
  } else if (message.length > MAX_MESSAGE_LENGTH) {
    errors.push(`message must not exceed ${MAX_MESSAGE_LENGTH} characters`);
  }

  const normalizedHistory = [];
  if (body.history !== undefined) {
    if (!Array.isArray(body.history)) {
      errors.push('history must be an array');
    } else if (body.history.length > MAX_HISTORY_ITEMS) {
      errors.push(`history must not exceed ${MAX_HISTORY_ITEMS} messages`);
    } else {
      body.history.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push(`history[${index}] must be an object`);
          return;
        }

        const rawRole = typeof entry.role === 'string' ? entry.role.trim().toLowerCase() : '';
        const role = rawRole === 'assistant' ? 'model' : rawRole;
        if (role !== 'user' && role !== 'model') {
          errors.push(`history[${index}].role must be "user" or "model"`);
          return;
        }

        const rawText = entry.text !== undefined ? entry.text : entry.content;
        const text = typeof rawText === 'string' ? rawText.trim() : '';
        if (!text) {
          errors.push(`history[${index}].text must be a non-empty string`);
          return;
        }
        if (text.length > MAX_HISTORY_TEXT_LENGTH) {
          errors.push(
            `history[${index}].text must not exceed ${MAX_HISTORY_TEXT_LENGTH} characters`
          );
          return;
        }

        normalizedHistory.push({
          role,
          parts: [{ text }],
        });
      });
    }
  }

  if (errors.length > 0) {
    return { errors, data: null };
  }

  return {
    errors: [],
    data: {
      message,
      history: normalizedHistory,
    },
  };
}

// Authenticated users (customer, operator, admin): EcoTrack AI recycling assistant
router.post(
  '/',
  requireAuth,
  requireRole(ROLES.CUSTOMER, ROLES.OPERATOR, ROLES.ADMIN),
  async (req, res) => {
    const { errors, data } = validateChatbotInput(req.body);
    if (errors.length > 0) {
      return res.status(400).json({ error: 'Validation failed', details: errors });
    }

    let ai;
    try {
      ai = await getGeminiClient();
    } catch (err) {
      return res.status(503).json({ error: 'AI assistant service is not configured' });
    }

    try {
      let activeCategories = [];
      try {
        activeCategories = await getCategoriesCollection()
          .find(
            { isActive: true },
            { projection: { _id: 0, name: 1, description: 1, acceptedWaste: 1, pricePerKg: 1 } }
          )
          .sort({ name: 1 })
          .limit(30)
          .toArray();
      } catch {
        activeCategories = [];
      }

      const model = getGeminiModel();
      const contents = [
        ...data.history,
        { role: 'user', parts: [{ text: data.message }] },
      ];

      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: buildSystemInstruction(activeCategories),
          maxOutputTokens: 512,
          temperature: 0.4,
        },
      });

      const reply = response && typeof response.text === 'string' ? response.text.trim() : '';
      if (!reply) {
        return res.status(502).json({ error: 'AI assistant returned an empty response' });
      }

      return res.status(200).json({
        reply,
        model,
      });
    } catch (error) {
      const status = error && (error.status || error.statusCode);
      if (status === 429) {
        return res.status(429).json({
          error: 'AI assistant rate limit reached. Please try again shortly.',
        });
      }
      return res.status(502).json({
        error: 'Failed to generate recycling guidance from AI assistant',
      });
    }
  }
);

module.exports = router;
