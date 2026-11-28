import { app } from '@azure/functions';
import { getVideos } from '../youtube.mjs';

// GET /api/videos  (add ?refresh to bypass the 3-minute cache)
app.http('videos', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request) => {
    try {
      const payload = await getVideos({ refresh: request.query.has('refresh') });
      return { jsonBody: payload, headers: { 'Cache-Control': 'public, max-age=60' } };
    } catch (err) {
      return { status: 502, jsonBody: { error: String(err?.message || err) } };
    }
  },
});
