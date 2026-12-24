import { formatDuration, formatTotalDuration } from "../format";
import type { Rotation } from "../types";

const SOURCE_BADGES = {
  new: <span className="badge info">New release</span>,
  random: null,
  cooldown: <span className="badge warning">From cooldown</span>,
};

export default function RotationView({ rotation, testMode, busy, onRegenerate, onReplace, onUseNow, onPlan, onCancelPlan }: {
  rotation: Rotation;
  testMode: boolean;
  busy: boolean;
  onRegenerate: () => void;
  onReplace: (trackId: string) => void;
  onUseNow: () => void;
  onPlan: () => void;
  onCancelPlan: () => void;
}) {
  return (
    <div className="stack">
      {rotation.dry_run
        ? (
          <div className={rotation.planned ? "rotation-banner banner planned" : "rotation-banner banner"}>
            <span><strong>{rotation.planned ? "Next rotation" : "Preview"}</strong> · {summary(rotation)}</span>
            <div className="actions">
              {rotation.planned && <button className="small" disabled={busy} onClick={onCancelPlan}>Cancel</button>}
              <button className="small" disabled={busy} onClick={onRegenerate}>Regenerate</button>
              {!rotation.planned && (
                <button className="small" disabled={busy || !rotation.order.length} onClick={onPlan}>Save next rotation</button>
              )}
              <button className="small primary" disabled={busy || !rotation.order.length} onClick={onUseNow}>Use now</button>
            </div>
          </div>
        )
        : <p className="success"><strong>{testMode ? "Test rotation done" : "Playlist updated"}</strong> · {summary(rotation)}</p>}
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
                  <div>
                    <span className="row">{pick.name}{SOURCE_BADGES[pick.source]}</span>
                    <small>{pick.album_name}</small>
                  </div>
                  {rotation.dry_run && (
                    <ReplaceButton name={pick.name} disabled={busy} onClick={() => onReplace(pick.track_id)} />
                  )}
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

function summary({ order }: Rotation): string {
  const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? "" : "s"}`;
  const newReleases = order.filter((pick) => pick.source === "new").length;
  return [
    count(order.length, "song"),
    formatTotalDuration(order.reduce((total, pick) => total + pick.duration, 0)),
    count(new Set(order.map((pick) => pick.artist_name)).size, "artist"),
    ...(newReleases ? [count(newReleases, "new release")] : []),
  ].join(" · ");
}

function ReplaceButton({ name, disabled, onClick }: { name: string; disabled: boolean; onClick: () => void }) {
  return (
    <button className="icon-button" aria-label={`Replace ${name}`} title="Replace" disabled={disabled} onClick={onClick}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4L20 15M20 20v-5h-5" />
      </svg>
    </button>
  );
}
