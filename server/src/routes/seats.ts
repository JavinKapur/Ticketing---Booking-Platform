import { Router } from 'express';
import { getSeats } from '../controllers/seats.js';

export const seatsRouter = Router();
seatsRouter.get('/seats', getSeats);
