import type { Metadata } from "next";
import { Memories } from "./Memories";

export const metadata: Metadata = { title: "About you" };

export default function Page() {
  return <Memories />;
}
