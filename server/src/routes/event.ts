import { Router } from 'express';
import { getEvent } from '../controllers/event.js';

export const eventRouter = Router();
eventRouter.get('/event', getEvent);

