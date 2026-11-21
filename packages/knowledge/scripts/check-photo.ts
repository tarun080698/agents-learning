import { fetchPlacePhoto } from "@trip/tools";
import { findPack } from "../src/index";

const pack = findPack("Vietnam")!;
const withPhotos = pack.experiences.filter((e) => e.photos.length > 0);
const duelsWithImages = pack.duels.filter((d) => d.a.image && d.b.image);
console.log("experiences with photos:", withPhotos.length, "of", pack.experiences.length, "| duels with both images:", duelsWithImages.length, "of", pack.duels.length);
const url = pack.experiences.find((e) => e.id === "hoi-an-lantern-boat")!.photos[0]!;
const ref = decodeURIComponent(new URL(url, "http://localhost").searchParams.get("ref")!);
const photo = await fetchPlacePhoto(ref, 400);
console.log("lantern boat photo:", photo.contentType, photo.bytes.byteLength, "bytes");
