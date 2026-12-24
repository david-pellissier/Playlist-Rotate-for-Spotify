import math
from collections import Counter
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..catalog import Entry, album_automatic_exclusion, load_catalog, song_artist_id
from ..db import get_session
from ..models import Album, Artist, DisabledAlbum, EnabledAlbum, EnabledTrack, Playlist, PlaylistTrack, Rule, Track, utcnow
from ..progress import running_jobs
from ..rotation import (
    Pick, RotationPlan, new_release_cutoff, plan_rotation, refresh_catalog, replacement_pick, replay_plan, rotate,
)
from ..schemas import (
    AlbumOut, ArtistOut, CatalogOut, PickOut, PlaylistIn, PlaylistOut, PlaylistSummary, ProgressOut,
    EnabledIn, PlanIn, ReplaceIn, RotationOut, RuleIn, RuleOut, SelectionOut, TrackOut,
)
from ..links import playlist_scope

router = APIRouter(prefix="/api/playlists")

ARTISTS_PER_PAGE = 20
SongStatus = Literal["available", "new", "cooldown", "current", "excluded"]
ReleaseType = Literal["album", "single"]


def release_type(entry: Entry) -> str:
    return "single" if entry.album.album_type == "single" else "album"


def artist_count(session: Session, playlist: Playlist) -> int:
    scope = playlist_scope(session, playlist)
    return len(scope.artists) + len(scope.missing)


def playlist_out(session: Session, playlist: Playlist) -> PlaylistOut:
    return PlaylistOut.model_validate(playlist).model_copy(update={"artist_count": artist_count(session, playlist)})


def get_playlist(playlist_id: int, session: Session = Depends(get_session)) -> Playlist:
    playlist = session.get(Playlist, playlist_id)
    if playlist is None:
        raise HTTPException(404, "Playlist not found")
    return playlist


def commit_or_conflict(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(409, "A playlist with this name already exists")


@router.get("", response_model=list[PlaylistSummary])
def list_playlists(session: Session = Depends(get_session)):
    return [
        PlaylistSummary(
            id=p.id,
            name=p.name,
            spotify_target=p.spotify_target,
            test_mode=p.test_mode,
            artist_count=artist_count(session, p),
            enabled=p.enabled,
            update_interval_days=p.update_interval_days,
            rotation_time=p.rotation_time,
            last_rotated_at=p.last_rotated_at,
            next_rotation_at=p.next_rotation_at,
            last_error=p.last_error,
            cover_url=p.cover_url,
        )
        for p in session.scalars(select(Playlist).order_by(Playlist.name))
    ]


@router.post("", response_model=PlaylistOut, status_code=201)
def create_playlist(data: PlaylistIn, session: Session = Depends(get_session)):
    playlist = Playlist(**data.model_dump())
    session.add(playlist)
    commit_or_conflict(session)
    return playlist_out(session, playlist)


@router.get("/{playlist_id}", response_model=PlaylistOut)
def read_playlist(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    return playlist_out(session, playlist)


@router.put("/{playlist_id}", response_model=PlaylistOut)
def update_playlist(data: PlaylistIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    playlist.set_spotify_target(data.spotify_target)
    for field, value in data.model_dump().items():
        setattr(playlist, field, value)
    commit_or_conflict(session)
    return playlist_out(session, playlist)


@router.put("/{playlist_id}/enabled", status_code=204)
def set_enabled(data: EnabledIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    playlist.enabled = data.enabled
    session.commit()


@router.get("/{playlist_id}/cover")
def read_cover(playlist: Playlist = Depends(get_playlist)):
    if not playlist.cover_url:
        raise HTTPException(404, "This playlist has no cover")
    return Response(
        playlist.cover.content,
        media_type=playlist.cover.content_type,
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.delete("/{playlist_id}", status_code=204)
def delete_playlist(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    session.delete(playlist)
    session.commit()


@router.post("/{playlist_id}/rules", response_model=RuleOut, status_code=201)
def create_playlist_rule(data: RuleIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    rule = Rule(playlist_id=playlist.id, **data.model_dump())
    session.add(rule)
    session.commit()
    return rule


@router.get("/{playlist_id}/catalog", response_model=CatalogOut)
def read_catalog(
    artist: list[str] = Query([]),
    hide_artist: list[str] = Query([]),
    status: list[SongStatus] = Query([]),
    release: list[ReleaseType] = Query([]),
    q: str = "",
    page: int = Query(1, ge=1),
    playlist: Playlist = Depends(get_playlist),
    session: Session = Depends(get_session),
):
    scope = playlist_scope(session, playlist)
    artists = scope.artists
    catalog = load_catalog(session, playlist, scope)
    names = {artist.id: artist.name for artist in artists}
    cutoff = new_release_cutoff(playlist, utcnow())
    query = q.strip().casefold()
    included, hidden_artists = set(artist), set(hide_artist)
    statuses, releases = set(status), set(release)

    shown_artists = [a for a in names if (not included or a in included) and a not in hidden_artists]
    candidates = [
        (entry, song_tags(entry, cutoff), release_type(entry))
        for current_artist in shown_artists
        for entry in catalog[current_artist]
        if matches_query(entry, query)
    ]
    status_counts = Counter(tag for _, tags, kind in candidates if not releases or kind in releases for tag in tags)
    type_counts = Counter(kind for _, tags, kind in candidates if not statuses or tags & statuses)
    selected: dict[str, list[Entry]] = {current_artist: [] for current_artist in shown_artists}
    for entry, tags, kind in candidates:
        if (not statuses or tags & statuses) and (not releases or kind in releases):
            selected[entry.artist_id].append(entry)
    matching_artists = [current_artist for current_artist, entries in selected.items() if entries]
    page = min(page, max(1, math.ceil(len(matching_artists) / ARTISTS_PER_PAGE)))
    start = (page - 1) * ARTISTS_PER_PAGE
    page_entries = [
        entry for current_artist in matching_artists[start:start + ARTISTS_PER_PAGE] for entry in selected[current_artist]
    ]

    albums: dict[tuple[str, str], AlbumOut] = {}
    for entry in page_entries:
        key = (entry.artist_id, entry.album.id)
        album = albums.get(key) or albums.setdefault(key, AlbumOut(
            id=entry.album.id,
            artist_id=entry.artist_id,
            name=entry.album.name,
            album_type=entry.album.album_type,
            release_date=entry.album.release_date,
            image_url=entry.album.image_url,
            exclusion=entry.album_status.exclusion,
            excluded_by=entry.album_status.excluded_by,
            forced=entry.album_status.forced,
            tracks=[],
        ))
        album.tracks.append(track_out(entry, cutoff))

    return CatalogOut(
        artists=[
            ArtistOut(
                id=artist.id,
                name=artist.name,
                image_url=artist.image_url or None,
                total=len(catalog[artist.id]),
                eligible=sum(e.eligible for e in catalog[artist.id]),
                on_cooldown=sum(e.cooldown > 0 for e in catalog[artist.id]),
            )
            for artist in artists
        ],
        missing_artists=scope.missing,
        albums=list(albums.values()),
        total_tracks=sum(len(entries) for entries in selected.values()),
        total_artists=len(matching_artists),
        status_counts=status_counts,
        type_counts=type_counts,
        page=page,
        page_size=ARTISTS_PER_PAGE,
    )


@router.put("/{playlist_id}/albums/{album_id}", status_code=204)
def set_album_enabled(
    album_id: str, data: EnabledIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)
):
    album = session.get(Album, album_id)
    if album is None:
        raise HTTPException(404, "Album not found")
    key = (playlist.id, album_id)
    delete_if_present(session, DisabledAlbum, key)
    delete_if_present(session, EnabledAlbum, key)
    linked = playlist_scope(session, playlist).linked
    unfiltered = any(song_artist_id(track, album) in linked for track in album.tracks)
    excluded_by_rule = not unfiltered and album_automatic_exclusion(session, playlist, album) is not None
    if data.enabled and excluded_by_rule:
        session.add(EnabledAlbum(playlist_id=playlist.id, album_id=album_id))
    elif not data.enabled and not excluded_by_rule:
        session.add(DisabledAlbum(playlist_id=playlist.id, album_id=album_id))
    session.commit()


@router.put("/{playlist_id}/tracks/{track_id}", status_code=204)
def set_track_enabled(
    track_id: str, data: EnabledIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)
):
    track = session.get(Track, track_id)
    if track is None:
        raise HTTPException(404, "Track not found")
    artist_id = song_artist_id(track, track.album)
    catalog = load_catalog(session, playlist, playlist_scope(session, playlist), [artist_id])
    entry = next((e for e in catalog.get(artist_id, []) if e.track.id == track_id), None)
    if entry is None:
        raise HTTPException(404, "Track not in this playlist")
    excluded_automatically = entry.status.automatic is not None

    state = session.get(PlaylistTrack, (playlist.id, track_id))
    if state is None:
        state = PlaylistTrack(playlist_id=playlist.id, track_id=track_id, cooldown=0, current=False, play_count=0)
        session.add(state)
    state.disabled = not data.enabled and not excluded_automatically

    delete_if_present(session, EnabledTrack, (playlist.id, track_id))
    if data.enabled and excluded_automatically:
        session.add(EnabledTrack(playlist_id=playlist.id, track_id=track_id))
    session.commit()


def delete_if_present(session: Session, model: type, key: tuple) -> None:
    if row := session.get(model, key):
        session.delete(row)
        session.flush()


@router.post("/{playlist_id}/clear-cooldowns", status_code=204)
def clear_cooldowns(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    session.execute(update(PlaylistTrack).where(PlaylistTrack.playlist_id == playlist.id).values(cooldown=0))
    session.commit()


@router.post("/{playlist_id}/sync", status_code=204)
async def sync_playlist(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    await refresh_catalog(session, playlist)


@router.get("/{playlist_id}/progress", response_model=ProgressOut | None)
def read_progress(playlist_id: int):
    return running_jobs.get(playlist_id)


@router.post("/{playlist_id}/rotate", response_model=RotationOut)
async def rotate_playlist(
    dry_run: bool = True,
    playlist: Playlist = Depends(get_playlist),
    session: Session = Depends(get_session),
):
    return rotation_out(await rotate(session, playlist, dry_run), dry_run)


@router.post("/{playlist_id}/preview", response_model=RotationOut)
def regenerate_preview(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    return rotation_out(plan_rotation(session, playlist, playlist_scope(session, playlist), utcnow()), True)


@router.post("/{playlist_id}/preview/replace", response_model=PickOut)
def replace_song(data: ReplaceIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    track = session.get(Track, data.track_id)
    artist = track and session.get(Artist, song_artist_id(track, track.album))
    if artist is None:
        raise HTTPException(404, "Track not found")
    catalog = load_catalog(session, playlist, playlist_scope(session, playlist), [artist.id])
    others = [planned for planned in planned_tracks(data) if planned[0] != track.id]
    entries = [entry for entry in catalog.get(artist.id, []) if entry.track.id != track.id]
    pick = replacement_pick(playlist, entries, others, data.rejected, utcnow())
    if pick is None:
        raise HTTPException(409, f"No other song available for {artist.name}")
    return pick_out(pick, artist.name)


@router.post("/{playlist_id}/rotate/planned", response_model=RotationOut)
async def rotate_planned(
    data: PlanIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)
):
    return rotation_out(await rotate(session, playlist, False, planned=planned_tracks(data)), False)


@router.get("/{playlist_id}/plan", response_model=RotationOut)
def read_plan(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    if not playlist.planned_tracks:
        raise HTTPException(404, "No rotation planned")
    plan = replay_plan(session, playlist, playlist_scope(session, playlist), playlist.planned_tracks)
    return rotation_out(plan, True).model_copy(update={"planned": True})


@router.put("/{playlist_id}/plan", status_code=204)
def save_plan(data: PlanIn, playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    playlist.planned_tracks = planned_tracks(data)
    session.commit()


@router.delete("/{playlist_id}/plan", status_code=204)
def cancel_plan(playlist: Playlist = Depends(get_playlist), session: Session = Depends(get_session)):
    playlist.planned_tracks = None
    session.commit()


def planned_tracks(data: PlanIn) -> list[list[str]]:
    return [[track.track_id, track.source] for track in data.tracks]


def rotation_out(plan: RotationPlan, dry_run: bool) -> RotationOut:
    names = {selection.artist.id: selection.artist.name for selection in plan.selections}
    return RotationOut(
        dry_run=dry_run,
        selections=[
            SelectionOut(
                artist_name=selection.artist.name,
                eligible=selection.eligible,
                cooldown=selection.cooldown,
                picks=[pick_out(pick, selection.artist.name) for pick in selection.picks],
            )
            for selection in plan.selections
        ],
        missing_artists=plan.missing_artists,
        skipped_artists=[artist.name for artist in plan.skipped_artists],
        order=[pick_out(pick, names[pick.entry.artist_id]) for pick in plan.order],
    )


def song_tags(entry: Entry, cutoff: date) -> set[str]:
    tags = {
        "available": entry.available and not entry.current,
        "new": entry.is_new_release(cutoff),
        "cooldown": entry.cooldown > 0,
        "current": entry.current,
        "excluded": not entry.eligible,
    }
    return {tag for tag, matches in tags.items() if matches}


def matches_query(entry: Entry, query: str) -> bool:
    return not query or query in entry.track.name.casefold() or query in entry.album.name.casefold()


def track_out(entry: Entry, cutoff: date) -> TrackOut:
    return TrackOut(
        id=entry.track.id,
        name=entry.track.name,
        duration=entry.track.duration_ms // 1000,
        released=entry.released,
        exclusion=entry.exclusion,
        new_release=entry.is_new_release(cutoff),
        excluded_by=entry.status.excluded_by,
        forced=entry.status.forced,
        cooldown=entry.cooldown,
        current=entry.current,
        play_count=entry.play_count,
    )


def pick_out(pick: Pick, artist_name: str) -> PickOut:
    track, album = pick.entry.track, pick.entry.album
    return PickOut(
        track_id=track.id,
        name=track.name,
        album_name=album.name,
        artist_name=artist_name,
        duration=track.duration_ms // 1000,
        source=pick.source,
    )
