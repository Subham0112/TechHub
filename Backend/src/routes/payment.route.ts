import express, { Router } from "express";
import authMiddleware from "../middlewares/auth.middleware";
import {
  cancelEsewaPayment,
  initiateEsewaPayment,
  verifyEsewaPayment,
} from "../controllers/payment.controller";

const router: Router = express.Router();

router.post("/esewa/initiate", authMiddleware, initiateEsewaPayment);
router.post("/esewa/verify", authMiddleware, verifyEsewaPayment);
router.post("/esewa/cancel", authMiddleware, cancelEsewaPayment);

export default router;
