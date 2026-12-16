// S1 has moved to /library (the Pixi song-select screen). This thin route
// redirects so old /select links (and S0's onSelect) keep working until S0's
// wiring is repointed.
import { redirect } from "next/navigation";

export default function SelectPage() {
  redirect("/library");
}
