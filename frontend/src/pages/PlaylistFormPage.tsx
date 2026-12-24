import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { useCoverAccent, usePageTheme } from "../coverAccent";
import { Checkbox, NumberField } from "../components/Fields";
import InfoTip from "../components/InfoTip";
import Panel from "../components/Panel";
import RuleList from "../components/RuleList";
import ScheduleFields from "../components/ScheduleFields";
import { todayIso } from "../format";
import { useAction, useLoader } from "../hooks";
import type { ArtistSelection, Playlist, PlaylistInput, Rule, Settings } from "../types";

function defaults(settings: Settings): PlaylistInput {
  return {
    name: "",
    spotify_target: "",
    test_mode: false,
    artists: "",
    songs_per_artist: 3,
    max_artists: null,
    artist_selection: "fair",
    new_releases_first: false,
    max_new_releases: 1,
    update_interval_days: 7,
    first_rotation_date: todayIso(),
    rotation_time: "06:00",
    shuffle: true,
    enabled: true,
    min_duration: settings.min_duration,
    max_duration: settings.max_duration,
    solo_only: settings.solo_only,
    exclude_duplicates: settings.exclude_duplicates,
    albums_only: settings.albums_only,
    disabled_rule_ids: [],
  };
}

export default function PlaylistFormPage() {
  const params = useParams();
  const id = params.id ? Number(params.id) : undefined;
  const navigate = useNavigate();
  const { data, error } = useLoader(
    () => Promise.all([api.settings(), api.rules(), id ? api.playlist(id) : Promise.resolve(undefined)]),
    [id],
  );
  usePageTheme(useCoverAccent(data?.[2]?.cover_url ?? null));
  const [form, setForm] = useState<PlaylistInput>();
  const [playlistRules, setPlaylistRules] = useState<Rule[]>([]);
  const save = useAction();
  const backTo = id ? `/playlists/${id}` : "/";

  useEffect(() => {
    if (!data) return;
    const [settings, , playlist] = data;
    setForm(playlist ?? defaults(settings));
    setPlaylistRules(playlist?.rules ?? []);
  }, [data]);

  if (error) return <p className="error">{error}</p>;
  if (!form || !data) return <p className="muted">Loading…</p>;
  const globalRules = data[1];

  function set<K extends keyof PlaylistInput>(key: K, value: PlaylistInput[K]) {
    setForm((current) => current && { ...current, [key]: value });
  }

  function toggleRule(ruleId: number, enabled: boolean) {
    const disabled = new Set(form!.disabled_rule_ids);
    if (enabled) disabled.delete(ruleId);
    else disabled.add(ruleId);
    set("disabled_rule_ids", [...disabled]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const saved = await save.run(() => (id ? api.updatePlaylist(id, form!) : api.createPlaylist(form!)));
    if (saved) navigate(`/playlists/${saved.id}`);
  }

  async function remove() {
    if (!confirm(`Delete the configuration "${form!.name}"? The Spotify playlist itself is kept.`)) return;
    const removed = await save.run(async () => {
      await api.deletePlaylist(id!);
      return true;
    });
    if (removed) navigate("/");
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="page-header">
        <div className="page-title">
          <Link to={backTo} className="back-link">← {id ? (data[2] as Playlist).name : "Playlists"}</Link>
          <h1>{id ? "Edit playlist" : "New playlist"}</h1>
        </div>
      </div>

      <Panel title="General">
        <div className="field-grid three-columns">
          <label>
            Name
            <input required value={form.name} onChange={(e) => set("name", e.target.value)} />
          </label>
          <label>
            <span>
              Spotify playlist
              <InfoTip text="Name, ID or URL. A playlist with this name is created if you don't own one." />
            </span>
            <input required value={form.spotify_target} onChange={(e) => set("spotify_target", e.target.value)} />
          </label>
          <Checkbox
            label="Test playlist"
            info="Rotates like any other playlist, but nothing is changed on Spotify."
            checked={form.test_mode}
            onChange={(v) => set("test_mode", v)}
          />
        </div>
        <label>
          <span>
            Artists
            <InfoTip text="One per line: an exact Spotify artist name, or a Spotify artist, album, song or playlist link. Songs from album, song and playlist links are never filtered, and their artist isn't checked for new releases. Add #artists at the end of a playlist link to use the main artist of each of its songs instead, like artist links. A linked playlist must be one of yours; it's read again at each refresh. Lines starting with #, and anything after a space and #, are ignored." />
          </span>
          <textarea rows={12} value={form.artists} onChange={(e) => set("artists", e.target.value)} />
        </label>
      </Panel>

      <ScheduleFields form={form} isNew={!id} onChange={set} />

      <Panel title="Rotation">
        <div className="field-grid three-columns">
          <NumberField
            label="Artists per rotation"
            min={1}
            value={form.max_artists}
            onChange={(v) => set("max_artists", v)}
            optional
            placeholder="All artists"
          />
          <label>
            <span>
              Artist choice
              <InfoTip text="Fair picks the artists left out the longest first." />
            </span>
            <select
              value={form.artist_selection}
              disabled={form.max_artists === null}
              onChange={(e) => set("artist_selection", e.target.value as ArtistSelection)}
            >
              <option value="fair">Fair</option>
              <option value="random">Random</option>
            </select>
          </label>
          <Checkbox
            label="New releases first"
            info="Artists with a new release are picked before the others."
            checked={form.new_releases_first}
            disabled={form.max_artists === null}
            onChange={(v) => set("new_releases_first", v)}
          />
          <NumberField label="Songs per artist" min={1} value={form.songs_per_artist} onChange={(v) => set("songs_per_artist", v as number)} />
          <NumberField
            label="Max new releases per artist"
            info="Songs released since the last rotation are picked first, up to this number."
            min={0}
            value={form.max_new_releases}
            onChange={(v) => set("max_new_releases", v as number)}
          />
          <Checkbox label="Shuffle track order" checked={form.shuffle} onChange={(v) => set("shuffle", v)} />
        </div>
      </Panel>

      <Panel title="Filters">
        <div className="field-grid three-columns">
          <NumberField label="Min duration (seconds)" min={0} value={form.min_duration} onChange={(v) => set("min_duration", v as number)} />
          <NumberField
            label="Max duration (seconds)"
            min={1}
            value={form.max_duration}
            onChange={(v) => set("max_duration", v)}
            optional
            placeholder="No limit"
          />
        </div>
        <div className="field-grid three-columns">
          <Checkbox label="Exclude songs with featured artists" checked={form.solo_only} onChange={(v) => set("solo_only", v)} />
          <Checkbox label="Exclude duplicates" checked={form.exclude_duplicates} onChange={(v) => set("exclude_duplicates", v)} />
          <Checkbox
            label="Albums only"
            info="Singles and EPs are only downloaded if another playlist with the same artist uses them."
            checked={form.albums_only}
            onChange={(v) => set("albums_only", v)}
          />
        </div>
      </Panel>

      <Panel title="Global rules" info="Click a rule to turn it off for this playlist. The list itself is managed in Settings.">
        <div className="chips">
          {globalRules.map((rule) => {
            const enabled = !form.disabled_rule_ids.includes(rule.id);
            return (
              <label key={rule.id} className={enabled ? "chip on" : "chip"}>
                <input type="checkbox" checked={enabled} onChange={(e) => toggleRule(rule.id, e.target.checked)} />
                {rule.kind === "regex" && <span className="chip-kind">regex</span>}
                {rule.pattern}
              </label>
            );
          })}
          {globalRules.length === 0 && <span className="muted">No global rules.</span>}
        </div>
      </Panel>

      <Panel title="Playlist rules" info="Changes are saved immediately.">
        {id ? (
          <RuleList
            rules={playlistRules}
            onCreate={async (kind, pattern) => {
              const rule = await api.createPlaylistRule(id, kind, pattern);
              setPlaylistRules((rules) => [...rules, rule]);
            }}
            onDelete={async (ruleId) => {
              await api.deleteRule(ruleId);
              setPlaylistRules((rules) => rules.filter((r) => r.id !== ruleId));
            }}
          />
        ) : (
          <p className="muted">Save the playlist first to add its own rules.</p>
        )}
      </Panel>

      <div className="form-footer">
        {id && <button type="button" className="ghost danger" disabled={save.busy} onClick={remove}>Delete</button>}
        {save.error && <span className="error">{save.error}</span>}
        <Link className="button" to={backTo}>Cancel</Link>
        <button className="primary" disabled={save.busy}>{id ? "Save" : "Create"}</button>
      </div>
    </form>
  );
}
