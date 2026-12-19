import type { Metadata } from "next";
import { PostComposer } from "./PostComposer";

export const metadata: Metadata = { title: "Post your trip" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PostComposer tripId={id} />;
}
