package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	_ "github.com/go-sql-driver/mysql"
)

var (
	errNotFound = errors.New("not found")
	errExists   = errors.New("already exists")
)

const kindCalendar = "calendar"
const kindAddressbook = "addressbook"

type Store struct {
	db *sql.DB
}

func openStore(ctx context.Context, dsn string) (*Store, error) {
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(16)
	db.SetMaxIdleConns(4)
	db.SetConnMaxLifetime(5 * time.Minute)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, err
	}
	s := &Store{db: db}
	if err := s.initSchema(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) initSchema(ctx context.Context) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS collections (
			user VARCHAR(190) NOT NULL,
			kind VARCHAR(16) NOT NULL,
			id VARCHAR(100) NOT NULL,
			name VARCHAR(255) NOT NULL DEFAULT '',
			description TEXT NOT NULL,
			color VARCHAR(32) NOT NULL DEFAULT '',
			components VARCHAR(255) NOT NULL DEFAULT '',
			ctag BIGINT UNSIGNED NOT NULL DEFAULT 1,
			PRIMARY KEY (user, kind, id)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS objects (
			user VARCHAR(190) NOT NULL,
			kind VARCHAR(16) NOT NULL,
			collection_id VARCHAR(100) NOT NULL,
			resource VARCHAR(255) NOT NULL,
			uid VARCHAR(255) NOT NULL DEFAULT '',
			etag CHAR(64) NOT NULL,
			size BIGINT UNSIGNED NOT NULL,
			mod_time DATETIME(6) NOT NULL,
			seq BIGINT UNSIGNED NOT NULL DEFAULT 0,
			data LONGBLOB NOT NULL,
			PRIMARY KEY (user, kind, collection_id, resource),
			KEY idx_objects_uid (user, kind, collection_id, uid),
			CONSTRAINT fk_objects_collection FOREIGN KEY (user, kind, collection_id)
				REFERENCES collections (user, kind, id) ON DELETE CASCADE
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS tombstones (
			user VARCHAR(190) NOT NULL,
			kind VARCHAR(16) NOT NULL,
			collection_id VARCHAR(100) NOT NULL,
			resource VARCHAR(255) NOT NULL,
			seq BIGINT UNSIGNED NOT NULL,
			deleted_at DATETIME(6) NOT NULL,
			PRIMARY KEY (user, kind, collection_id, resource),
			CONSTRAINT fk_tombstones_collection FOREIGN KEY (user, kind, collection_id)
				REFERENCES collections (user, kind, id) ON DELETE CASCADE
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
		`CREATE TABLE IF NOT EXISTS dead_properties (
			user VARCHAR(190) NOT NULL,
			path VARCHAR(384) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
			ns VARCHAR(190) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
			name VARCHAR(190) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
			value LONGTEXT NOT NULL,
			PRIMARY KEY (user, path, ns, name)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	}
	for _, stmt := range stmts {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("init schema: %w", err)
		}
	}
	if _, err := s.db.ExecContext(ctx,
		`ALTER TABLE objects ADD COLUMN seq BIGINT UNSIGNED NOT NULL DEFAULT 0`); err != nil &&
		!strings.Contains(err.Error(), "Duplicate column") {
		return fmt.Errorf("migrate objects.seq: %w", err)
	}
	return nil
}

type Collection struct {
	User        string
	Kind        string
	ID          string
	Name        string
	Description string
	Color       string
	Components  string
	Ctag        uint64
}

func (c Collection) ComponentList() []string {
	var out []string
	for _, part := range strings.Split(c.Components, ",") {
		part = strings.TrimSpace(part)
		if part != "" {
			out = append(out, part)
		}
	}
	return out
}

func scanCollection(row interface{ Scan(...any) error }) (*Collection, error) {
	var c Collection
	if err := row.Scan(&c.User, &c.Kind, &c.ID, &c.Name, &c.Description, &c.Color, &c.Components, &c.Ctag); err != nil {
		return nil, err
	}
	return &c, nil
}

func (s *Store) listCollections(ctx context.Context, user, kind string) ([]Collection, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT user, kind, id, name, description, color, components, ctag
		 FROM collections WHERE user = ? AND kind = ? ORDER BY id`, user, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Collection
	for rows.Next() {
		c, err := scanCollection(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *c)
	}
	return out, rows.Err()
}

func (s *Store) getCollection(ctx context.Context, user, kind, id string) (*Collection, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT user, kind, id, name, description, color, components, ctag
		 FROM collections WHERE user = ? AND kind = ? AND id = ?`, user, kind, id)
	c, err := scanCollection(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	return c, err
}

func (s *Store) createCollection(ctx context.Context, c Collection) error {
	if _, err := s.getCollection(ctx, c.User, c.Kind, c.ID); err == nil {
		return errExists
	} else if !errors.Is(err, errNotFound) {
		return err
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO collections (user, kind, id, name, description, color, components, ctag)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
		c.User, c.Kind, c.ID, c.Name, c.Description, c.Color, c.Components)
	return err
}

func (s *Store) updateCollection(ctx context.Context, c Collection) error {
	res, err := s.db.ExecContext(ctx,
		`UPDATE collections SET name = ?, description = ?, color = ?, components = ?, ctag = ctag + 1
		 WHERE user = ? AND kind = ? AND id = ?`,
		c.Name, c.Description, c.Color, c.Components, c.User, c.Kind, c.ID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return errNotFound
	}
	return nil
}

func (s *Store) deleteCollection(ctx context.Context, user, kind, id string) error {
	res, err := s.db.ExecContext(ctx,
		`DELETE FROM collections WHERE user = ? AND kind = ? AND id = ?`, user, kind, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return errNotFound
	}
	return nil
}

type Object struct {
	Resource string
	UID      string
	ETag     string
	Size     int64
	ModTime  time.Time
	Seq      uint64
	Data     []byte
}

const objectColumns = `resource, uid, etag, size, mod_time, seq, data`

func scanObject(row interface{ Scan(...any) error }) (*Object, error) {
	var o Object
	var mod time.Time
	if err := row.Scan(&o.Resource, &o.UID, &o.ETag, &o.Size, &mod, &o.Seq, &o.Data); err != nil {
		return nil, err
	}
	o.ModTime = mod.UTC()
	return &o, nil
}

func (s *Store) listObjects(ctx context.Context, user, kind, collID string) ([]Object, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+objectColumns+` FROM objects
		 WHERE user = ? AND kind = ? AND collection_id = ? ORDER BY resource`, user, kind, collID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Object
	for rows.Next() {
		o, err := scanObject(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *o)
	}
	return out, rows.Err()
}

func (s *Store) listObjectsSince(ctx context.Context, user, kind, collID string, since uint64) ([]Object, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+objectColumns+` FROM objects
		 WHERE user = ? AND kind = ? AND collection_id = ? AND seq > ? ORDER BY resource`,
		user, kind, collID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Object
	for rows.Next() {
		o, err := scanObject(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *o)
	}
	return out, rows.Err()
}

func (s *Store) listTombstonesSince(ctx context.Context, user, kind, collID string, since uint64) ([]string, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT resource FROM tombstones
		 WHERE user = ? AND kind = ? AND collection_id = ? AND seq > ? ORDER BY resource`,
		user, kind, collID, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var res string
		if err := rows.Scan(&res); err != nil {
			return nil, err
		}
		out = append(out, res)
	}
	return out, rows.Err()
}

func (s *Store) getObject(ctx context.Context, user, kind, collID, resource string) (*Object, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT `+objectColumns+` FROM objects
		 WHERE user = ? AND kind = ? AND collection_id = ? AND resource = ?`,
		user, kind, collID, resource)
	o, err := scanObject(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	return o, nil
}

func (s *Store) uidConflict(ctx context.Context, user, kind, collID, uid, exceptResource string) (bool, error) {
	if uid == "" {
		return false, nil
	}
	var one int
	err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM objects WHERE user = ? AND kind = ? AND collection_id = ? AND uid = ? AND resource <> ? LIMIT 1`,
		user, kind, collID, uid, exceptResource).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) nextSeqTx(ctx context.Context, tx *sql.Tx, user, kind, collID string) (uint64, error) {
	res, err := tx.ExecContext(ctx,
		`UPDATE collections SET ctag = ctag + 1 WHERE user = ? AND kind = ? AND id = ?`,
		user, kind, collID)
	if err != nil {
		return 0, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return 0, err
	} else if n == 0 {
		return 0, errNotFound
	}
	var seq uint64
	if err := tx.QueryRowContext(ctx,
		`SELECT ctag FROM collections WHERE user = ? AND kind = ? AND id = ?`,
		user, kind, collID).Scan(&seq); err != nil {
		return 0, err
	}
	return seq, nil
}

func (s *Store) putObject(ctx context.Context, user, kind, collID, resource, uid, etag string, mod time.Time, data []byte) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT 1 FROM collections WHERE user = ? AND kind = ? AND id = ? FOR UPDATE`,
		user, kind, collID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	} else if err != nil {
		return err
	}

	seq, err := s.nextSeqTx(ctx, tx, user, kind, collID)
	if err != nil {
		return err
	}

	var current string
	err = tx.QueryRowContext(ctx,
		`SELECT resource FROM objects WHERE user = ? AND kind = ? AND collection_id = ? AND resource = ? FOR UPDATE`,
		user, kind, collID, resource).Scan(&current)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx,
			`INSERT INTO objects (user, kind, collection_id, resource, uid, etag, size, mod_time, seq, data)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			user, kind, collID, resource, uid, etag, len(data), mod.UTC(), seq, data)
		if err != nil {
			return err
		}
	case err != nil:
		return err
	default:
		_, err = tx.ExecContext(ctx,
			`UPDATE objects SET uid = ?, etag = ?, size = ?, mod_time = ?, seq = ?, data = ?
			 WHERE user = ? AND kind = ? AND collection_id = ? AND resource = ?`,
			uid, etag, len(data), mod.UTC(), seq, data, user, kind, collID, resource)
		if err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM tombstones WHERE user = ? AND kind = ? AND collection_id = ? AND resource = ?`,
		user, kind, collID, resource); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) deleteObject(ctx context.Context, user, kind, collID, resource string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.ExecContext(ctx,
		`DELETE FROM objects WHERE user = ? AND kind = ? AND collection_id = ? AND resource = ?`,
		user, kind, collID, resource)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return errNotFound
	}
	seq, err := s.nextSeqTx(ctx, tx, user, kind, collID)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`REPLACE INTO tombstones (user, kind, collection_id, resource, seq, deleted_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		user, kind, collID, resource, seq, time.Now().UTC().Truncate(time.Microsecond)); err != nil {
		return err
	}
	return tx.Commit()
}

type deadPropKey struct {
	Space string
	Local string
}

type deadProp struct {
	Space string
	Local string
	Raw   string
}

func (s *Store) getDeadProps(ctx context.Context, user, path string) ([]deadProp, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT ns, name, value FROM dead_properties WHERE user = ? AND path = ?`, user, path)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []deadProp
	for rows.Next() {
		var p deadProp
		if err := rows.Scan(&p.Space, &p.Local, &p.Raw); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) setDeadProps(ctx context.Context, user, path string, sets []deadProp, removes []deadPropKey) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, p := range sets {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO dead_properties (user, path, ns, name, value) VALUES (?, ?, ?, ?, ?)
			 ON DUPLICATE KEY UPDATE value = VALUES(value)`,
			user, path, p.Space, p.Local, p.Raw); err != nil {
			return err
		}
	}
	for _, k := range removes {
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM dead_properties WHERE user = ? AND path = ? AND ns = ? AND name = ?`,
			user, path, k.Space, k.Local); err != nil {
			return err
		}
	}
	return tx.Commit()
}
