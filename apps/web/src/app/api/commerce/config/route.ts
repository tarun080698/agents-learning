import { commerceConfig } from "@trip/commerce";
import { json } from "@/lib/server/http";
import { commerceFail } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public: the booking mode and what the UI labels (test mode, which partner links earn, Koolee pricing). No secrets. */
export async function GET() {
  try {
    return json(commerceConfig());
  } catch (err) {
    return commerceFail(err);
  }
}
