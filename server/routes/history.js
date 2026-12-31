/**
 * Video history, shown in Settings
 */

import { Router } from 'express';
import { listHistory, removeFromHistory } from '../services/history.js';

const router = Router();

router.get('/', (req, res) => {
  res.json({ history: listHistory() });
});

router.delete('/:id', (req, res) => {
  if (!removeFromHistory(req.params.id)) return res.status(404).json({ error: 'That link is already gone' });
  res.json({ message: 'Removed from the history' });
});

export default router;
