import { Navigate, useParams } from "react-router-dom";

import GameView from "../components/GameView";
import { games, gameBuildUrl } from "../data/games";
import NotFound from "./NotFound";

/** A game's bare address (/clayzics) goes to its play page. */
export function GameHome() {
  const { slug } = useParams();
  return games.some((g) => g.slug === slug) ? (
    <Navigate to="play" replace />
  ) : (
    <NotFound />
  );
}

/** One page template for every game playable on the site: /<slug>/play. */
export default function GamePage() {
  const { slug } = useParams();
  const game = games.find((g) => g.slug === slug);

  if (!game) return <NotFound />;

  return (
    <GameView
      game={game}
      src={gameBuildUrl(game)}
      back={{ to: { pathname: "/", hash: "#projects" }, label: "All projects" }}
    />
  );
}
