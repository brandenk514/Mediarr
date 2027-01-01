-- For CI's upgrade-path job: a library from before Mediarr read the files itself,
-- in the schema of a release that could still sync with Plex and Jellyfin (#648).
insert into media_servers (id, name, type, url)
  values ('00000000-0000-4000-8000-0000000000a1', 'Server', 'jellyfin', 'http://server.invalid');
insert into media_libraries (id, media_server_id, external_id, content_type, module_id, name, path)
  values ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000a1', '1', 'movies', 'movies', 'Movies', '/data/movies');
insert into media_items (id, media_library_id, external_id, content_type, title, details) values
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000b1', '1', 'movie', 'Nosferatu', '{"filePath": "/data/movies/Nosferatu (1922).mkv"}'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000b1', '2', 'movie', 'Metropolis', '{"filePath": "/data/movies/Metropolis (1927).mkv"}');
insert into movies (id, title, year, media_item_id, file_path) values
  ('00000000-0000-4000-8000-000000000001', 'Nosferatu', 1922, '00000000-0000-4000-8000-0000000000c1', '/data/movies/Nosferatu (1922).mkv'),
  ('00000000-0000-4000-8000-000000000002', 'Metropolis', 1927, '00000000-0000-4000-8000-0000000000c2', null);
