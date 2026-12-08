// Every /api/* request lands here and is dispatched to lib/routes/* (same paths as the old FastAPI backend).
import { dispatch } from "@/lib/router";
import "@/lib/routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = dispatch;
export const POST = dispatch;
export const PATCH = dispatch;
export const PUT = dispatch;
export const DELETE = dispatch;
export const OPTIONS = dispatch;
