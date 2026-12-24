import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { useCoverAccent, usePageTheme } from "../coverAccent";
import CatalogView from "../components/CatalogView";
import HistoryView from "../components/HistoryView";
import JobProgress, { useJobProgress } from "../components/JobProgress";
import Menu from "../components/Menu";
import PlaylistCover from "../components/PlaylistCover";
import RotationView from "../components/RotationView";
import ScheduleToggle from "../components/ScheduleToggle";
import { formatDate, formatSchedule } from "../format";
import { useAction, useLoader } from "../hooks";
import type { Pick, Rotation } from "../types";

type Tab = "songs" | "rotation" | "history";

export default function PlaylistPage() {
  const id = Number(useParams().id);
  const { data: playlist, error, reload } = useLoader(() => api.playlist(id), [id]);
  usePageTheme(useCoverAccent(playlist?.cover_url ?? null));
  const [tab, setTab] = useState<Tab>("songs");
  const [rotation, setRotation] = useState<Rotation>();
  const [rejected, setRejected] = useState<string[]>([]);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const action = useAction();
  const previewEdit = useAction();
  const progress = useJobProgress(id, action.busy, () => {
    reload();
    setCatalogVersion((v) => v + 1);
  });
  const working = action.busy || progress !== null;
  const hasPlan = (playlist?.planned_count ?? 0) > 0;

  useEffect(() => {
    if (hasPlan && !rotation) api.plan(id).then(setRotation, () => {});
  }, [id, hasPlan]);

  async function show(load: () => Promise<Rotation>) {
    const result = await action.run(load);
    if (result) {
      setRotation(result);
      setRejected([]);
      setTab("rotation");
    }
    reload();
    setCatalogVersion((v) => v + 1);
  }

  function preview() {
    show(() => (hasPlan ? api.plan(id) : api.rotate(id, true)));
  }

  function rotateNow() {
    if (playlist!.test_mode || confirm("Replace the Spotify playlist content now?")) show(() => api.rotate(id, false));
  }

  async function useNow() {
    if (!playlist!.test_mode && !confirm("Replace the Spotify playlist content with this preview now?")) return;
    const result = await action.run(() => api.rotatePlanned(id, rotation!.order));
    if (result) setRotation(result);
    reload();
    setCatalogVersion((v) => v + 1);
  }

  async function regenerate() {
    const result = await previewEdit.run(() => api.regenerate(id));
    if (!result) return;
    setRotation(result);
    setRejected([]);
  }

  async function replaceSong(trackId: string) {
    const replacement = await previewEdit.run(() => api.replaceSong(id, rotation!.order, trackId, rejected));
    if (!replacement) return;
    const swap = (pick: Pick) => (pick.track_id === trackId ? replacement : pick);
    setRotation({
      ...rotation!,
      planned: false,
      selections: rotation!.selections.map((selection) => ({ ...selection, picks: selection.picks.map(swap) })),
      order: rotation!.order.map(swap),
    });
    setRejected([...rejected, trackId]);
  }

  async function planNext() {
    const saved = await action.run(() => api.savePlan(id, rotation!.order).then(() => true));
    if (saved) setRotation({ ...rotation!, planned: true });
    reload();
  }

  async function cancelPlan() {
    await action.run(() => api.cancelPlan(id));
    if (rotation?.planned) setRotation({ ...rotation, planned: false });
    reload();
  }

  async function refresh() {
    await action.run(() => api.sync(id));
    setCatalogVersion((v) => v + 1);
  }

  async function toggleSchedule() {
    await action.run(() => api.setEnabled(id, !playlist!.enabled));
    reload();
  }

  async function clearCooldowns() {
    if (!confirm("Reset the cooldown of every song in this playlist?")) return;
    await action.run(() => api.clearCooldowns(id));
    setCatalogVersion((v) => v + 1);
  }

  if (error) return <p className="error">{error}</p>;
  if (!playlist) return <p className="muted">Loading…</p>;
  const artistsPerRotation = Math.min(playlist.max_artists ?? Infinity, playlist.artist_count);

  return (
    <section className="stack">
      <Link to="/" className="back-link">← Playlists</Link>
      <div className="playlist-hero">
        <div
          className="hero-cover"
          style={playlist.cover_url ? ({ "--hero-image": `url("${playlist.cover_url}")` } as CSSProperties) : undefined}
        >
          <div className="hero-glow" aria-hidden="true" />
          <PlaylistCover name={playlist.name} url={playlist.cover_url} size="large" />
        </div>
        <div className="page-title">
          {playlist.test_mode
            ? <span className="hero-eyebrow">Test playlist</span>
            : playlist.spotify_target !== playlist.name && (
              <span className="hero-eyebrow">
                Playlist · <SpotifyLink id={playlist.spotify_id}>{playlist.spotify_target}</SpotifyLink>
              </span>
            )}
          <h1><SpotifyLink id={playlist.spotify_id}>{playlist.name}</SpotifyLink></h1>
          <div className="actions">
            <ScheduleToggle enabled={playlist.enabled} error={playlist.last_error} busy={working} onToggle={toggleSchedule} />
            <Link className="button" to={`/playlists/${id}/edit`}>Edit</Link>
            <Menu label="More">
              <button disabled={working} onClick={refresh}>Refresh catalog</button>
              <button disabled={working} onClick={clearCooldowns}>Clear cooldowns</button>
              <a className="button" href={api.exportUrl(id)} download>Export configuration</a>
            </Menu>
            <button disabled={working} onClick={preview}>Preview</button>
            <button className="primary" disabled={working} onClick={rotateNow}>Rotate now</button>
          </div>
        </div>
      </div>

      <div className="stats">
        <Stat
          label="Next rotation"
          value={playlist.enabled ? formatDate(playlist.next_rotation_at) : "—"}
          hint={hasPlan && <span className="planned">Planned</span>}
        />
        <Stat label="Schedule" value={formatSchedule(playlist.update_interval_days, playlist.rotation_time)} />
        <Stat
          label="Songs per rotation"
          value={String(artistsPerRotation * playlist.songs_per_artist)}
          hint={`${artistsPerRotation} of ${playlist.artist_count} artists × ${playlist.songs_per_artist}`}
        />
        <Stat label="Last rotation" value={formatDate(playlist.last_rotated_at)} />
      </div>

      {progress ? <JobProgress progress={progress} /> : action.busy && <p className="muted">Working…</p>}
      {action.error && <p className="error">{action.error}</p>}
      {playlist.last_error && <p className="error"><strong>Last rotation failed:</strong> {playlist.last_error}</p>}

      <div className="tabs" role="tablist">
        <TabButton active={tab === "songs"} onClick={() => setTab("songs")}>Songs</TabButton>
        <TabButton active={tab === "rotation"} onClick={() => setTab("rotation")}>Rotation preview</TabButton>
        <TabButton active={tab === "history"} onClick={() => setTab("history")}>History</TabButton>
      </div>

      {tab === "songs" && <CatalogView playlistId={id} albumsOnly={playlist.albums_only} version={catalogVersion} />}
      {tab === "history" && (
        <HistoryView
          playlistId={id}
          testMode={playlist.test_mode}
          version={catalogVersion}
          onRewound={() => setCatalogVersion((v) => v + 1)}
        />
      )}
      {tab === "rotation" && (rotation
        ? (
          <>
            {previewEdit.error && <p className="error">{previewEdit.error}</p>}
            <RotationView
              rotation={rotation}
              testMode={playlist.test_mode}
              busy={working || previewEdit.busy}
              onRegenerate={regenerate}
              onReplace={replaceSong}
              onUseNow={useNow}
              onPlan={planNext}
              onCancelPlan={cancelPlan}
            />
          </>
        )
        : (
          <div className="empty-state">
            <button disabled={working} onClick={preview}>Preview the next rotation</button>
          </div>
        ))}
    </section>
  );
}

function SpotifyLink({ id, children }: { id: string | null; children: string }) {
  return id ? <a href={`spotify:playlist:${id}`} title="Open in Spotify">{children}</a> : children;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: ReactNode }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <small>{hint}</small>}
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button role="tab" aria-selected={active} className={active ? "active" : ""} onClick={onClick}>
      {children}
    </button>
  );
}
