package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/xorhub/waas/api-server/internal/database"
)

// SQLBrandingRepository implements BrandingRepository on PostgreSQL/SQLite.
type SQLBrandingRepository struct {
	db *database.DB
}

func NewSQLBrandingRepository(db *database.DB) *SQLBrandingRepository {
	return &SQLBrandingRepository{db: db}
}

func (r *SQLBrandingRepository) Settings(ctx context.Context) ([]byte, error) {
	var raw string
	err := r.db.QueryRowContext(ctx, `SELECT settings FROM branding_settings WHERE id = 1`).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading branding settings: %w", err)
	}
	return []byte(raw), nil
}

func (r *SQLBrandingRepository) SaveSettings(ctx context.Context, settings []byte, at time.Time) error {
	query := r.db.Rebind(`INSERT INTO branding_settings (id, settings, updated_at) VALUES (1, ?, ?)
		ON CONFLICT (id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`)
	if _, err := r.db.ExecContext(ctx, query, string(settings), timeArg(at)); err != nil {
		return fmt.Errorf("saving branding settings: %w", err)
	}
	return nil
}

func (r *SQLBrandingRepository) ImageETags(ctx context.Context) (map[string]string, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT slot, etag FROM branding_images`)
	if err != nil {
		return nil, fmt.Errorf("listing branding images: %w", err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var slot, etag string
		if err := rows.Scan(&slot, &etag); err != nil {
			return nil, fmt.Errorf("scanning branding image row: %w", err)
		}
		out[slot] = etag
	}
	return out, rows.Err()
}

func (r *SQLBrandingRepository) Image(ctx context.Context, slot string) (*BrandingImage, error) {
	img := BrandingImage{Slot: slot}
	query := r.db.Rebind(`SELECT content_type, data, etag FROM branding_images WHERE slot = ?`)
	err := r.db.QueryRowContext(ctx, query, slot).Scan(&img.ContentType, &img.Data, &img.ETag)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrBrandingImageNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("reading branding image %s: %w", slot, err)
	}
	return &img, nil
}

func (r *SQLBrandingRepository) SaveImage(ctx context.Context, img *BrandingImage, at time.Time) error {
	query := r.db.Rebind(`INSERT INTO branding_images (slot, content_type, data, etag, updated_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (slot) DO UPDATE SET content_type = excluded.content_type, data = excluded.data,
			etag = excluded.etag, updated_at = excluded.updated_at`)
	if _, err := r.db.ExecContext(ctx, query, img.Slot, img.ContentType, img.Data, img.ETag, timeArg(at)); err != nil {
		return fmt.Errorf("saving branding image %s: %w", img.Slot, err)
	}
	return nil
}

func (r *SQLBrandingRepository) DeleteImage(ctx context.Context, slot string) error {
	res, err := r.db.ExecContext(ctx, r.db.Rebind(`DELETE FROM branding_images WHERE slot = ?`), slot)
	if err != nil {
		return fmt.Errorf("deleting branding image %s: %w", slot, err)
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return ErrBrandingImageNotFound
	}
	return nil
}
