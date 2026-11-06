import { Router } from "express";
import { authRouter } from "./auth.routes";
import { workspaceRouter } from "./workspace.routes";

export const apiV1 = Router();
apiV1.use("/auth", authRouter);
apiV1.use("/workspaces", workspaceRouter);
