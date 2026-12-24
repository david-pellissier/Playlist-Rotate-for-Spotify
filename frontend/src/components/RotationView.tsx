import { formatDuration } from "../format";
import type { Rotation } from "../types";

const SOURCE_BADGES = {
  new: <span className="badge info">New release</span>,
  random: null,
  cooldown: <span className="badge warning">From cooldown</span>,
};

export default function RotationView({ rotation, busy, onUseNow, onPlan }: {
  rotation: Rotation;
  busy: boolean;
  onUseNow: () => void;
  onPlan: () => void;
}) {
  return (
    <div className="stack">
      {rotation.dry_run
        ? (
          <div className="notice banner">
            <span><strong>{rotation.planned ? "Next rotation" : "Preview"}</strong> · {rotation.order.length} songs</span>
            <div className="actions">
              {!rotation.planned && (
                <button className="small" disabled={busy || !rotation.order.length} onClick={onPlan}>Use for next rotation</button>
              )}
              <button className="small primary" disabled={busy || !rotation.order.length} onClick={onUseNow}>Use now</button>
            </div>
          </div>
        )
        : <p className="success"><strong>Playlist updated</strong> · {rotation.order.length} songs</p>}
      {rotation.skipped_artists.length > 0 && (
        <p className="muted">
          <strong>Sitting out:</strong> {rotation.skipped_artists.join(", ")}
        </p>
      )}
      {rotation.missing_artists.length > 0 && (
        <p className="error"><strong>No exact Spotify match for:</strong> {rotation.missing_artists.join(", ")}</p>
      )}
      <div className="cards">
        {rotation.selections.map((selection) => (
          <article key={selection.artist_name} className="card">
            <div>
              <h3>{selection.artist_name}</h3>
              <small>{selection.eligible} eligible · cooldown {selection.cooldown}</small>
            </div>
            <ul className="plain">
              {selection.picks.map((pick) => (
                <li key={pick.track_id} className="pick">
                  <span className="row">{pick.name}{SOURCE_BADGES[pick.source]}</span>
                  <small>{pick.album_name}</small>
                </li>
              ))}
              {selection.picks.length === 0 && <li className="error">No eligible songs</li>}
            </ul>
          </article>
        ))}
      </div>
      <h2>Playlist order</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th className="numeric">#</th>
              <th>Song</th>
              <th className="hide-sm">Artist</th>
              <th className="hide-sm">Album</th>
              <th className="numeric hide-sm">Length</th>
            </tr>
          </thead>
          <tbody>
            {rotation.order.map((pick, index) => (
              <tr key={pick.track_id}>
                <td className="numeric muted">{index + 1}</td>
                <td>
                  {pick.name}
                  <small className="show-sm">{pick.artist_name} · {pick.album_name}</small>
                </td>
                <td className="hide-sm">{pick.artist_name}</td>
                <td className="muted hide-sm">{pick.album_name}</td>
                <td className="numeric muted hide-sm">{formatDuration(pick.duration)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
