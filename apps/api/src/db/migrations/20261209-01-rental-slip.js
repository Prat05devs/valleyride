'use strict';
/**
 * The client's rental slip (docs/RENTAL-SLIP-PICKUP-DESIGN.md): rider profile and per-booking check-in, the terms
 * version accepted at checkout, a running slip number, the condition video confirmed by the desk, digital signing,
 * helmets and papers as their own columns, the full driving licence number (never Aadhaar) and the colour per unit.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });

      // Bookings: terms accepted at checkout, and the slip's S.No. (given when the payment is confirmed).
      await queryInterface.addColumn('bookings', 'terms_version', { type: Sequelize.STRING(20) }, { transaction });
      await queryInterface.addColumn('bookings', 'terms_accepted_at', { type: Sequelize.DATE }, { transaction });
      await q('CREATE SEQUENCE bookings_slip_no_seq START 1');
      await queryInterface.addColumn('bookings', 'slip_no', { type: Sequelize.BIGINT, unique: true }, { transaction });
      // Bookings that are already paid get their numbers now, in payment order.
      await q(`UPDATE bookings b SET slip_no = n.no FROM (
        SELECT id, nextval('bookings_slip_no_seq') AS no FROM (SELECT id FROM bookings
          WHERE status IN ('CONFIRMED','ONGOING','COMPLETED','DEPOSIT_SETTLED') ORDER BY created_at) o) n WHERE n.id = b.id`);

      await queryInterface.createTable('rider_profiles', {
        user_id:                { type: Sequelize.UUID, primaryKey: true, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' },
        father_name:            { type: Sequelize.STRING(120) },
        whatsapp_phone:         { type: Sequelize.STRING(16) },
        permanent_address:      { type: Sequelize.TEXT },
        emergency_name:         { type: Sequelize.STRING(80) },
        emergency_phone:        { type: Sequelize.STRING(16) },
        emergency_relationship: { type: Sequelize.STRING(20) },
        created_at:             { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
        updated_at:             { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
      }, { transaction });

      await queryInterface.createTable('booking_checkins', {
        booking_id:        { type: Sequelize.UUID, primaryKey: true, references: { model: 'bookings', key: 'id' }, onDelete: 'CASCADE' },
        full_name:         { type: Sequelize.STRING(120), allowNull: false },
        father_name:       { type: Sequelize.STRING(120) },
        whatsapp_phone:    { type: Sequelize.STRING(16), allowNull: false },
        permanent_address: { type: Sequelize.TEXT, allowNull: false },
        arriving_from:     { type: Sequelize.STRING(120), allowNull: false },
        stay_type:         { type: Sequelize.STRING(10), allowNull: false },
        dorm_room_no:      { type: Sequelize.STRING(20) },
        stay_name:         { type: Sequelize.STRING(160) },
        destination:       { type: Sequelize.STRING(200), allowNull: false },
        emergency_contact: { type: Sequelize.JSONB, allowNull: false },
        completed_via:     { type: Sequelize.STRING(8), allowNull: false },
        completed_by:      { type: Sequelize.UUID, allowNull: false, references: { model: 'users', key: 'id' } },
        created_at:        { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
        updated_at:        { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
      }, { transaction });
      await q(`ALTER TABLE booking_checkins
        ADD CONSTRAINT booking_checkins_via CHECK (completed_via IN ('RIDER','STAFF')),
        ADD CONSTRAINT booking_checkins_stay CHECK ((stay_type = 'DORM_HUB' AND dorm_room_no IS NOT NULL) OR (stay_type = 'OTHER' AND stay_name IS NOT NULL))`);

      // Condition video on WhatsApp: only the desk's confirmation is stored, never the video (§7.3).
      await queryInterface.createTable('condition_videos', {
        booking_id:   { type: Sequelize.UUID, allowNull: false, primaryKey: true, references: { model: 'bookings', key: 'id' }, onDelete: 'CASCADE' },
        type:         { type: Sequelize.STRING(6), allowNull: false, primaryKey: true },
        status:       { type: Sequelize.STRING(10), allowNull: false },
        note:         { type: Sequelize.STRING(200) },
        confirmed_at: { type: Sequelize.DATE },
        confirmed_by: { type: Sequelize.UUID, references: { model: 'users', key: 'id' } },
        updated_by:   { type: Sequelize.UUID, allowNull: false, references: { model: 'users', key: 'id' } },
        created_at:   { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
        updated_at:   { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
      }, { transaction });
      await q(`ALTER TABLE condition_videos
        ADD CONSTRAINT condition_videos_type CHECK (type IN ('PICKUP','RETURN')),
        ADD CONSTRAINT condition_videos_status CHECK (status IN ('RESEND','CONFIRMED')),
        ADD CONSTRAINT condition_videos_confirmed CHECK ((status = 'CONFIRMED') = (confirmed_at IS NOT NULL))`);

      // Handovers: typed helmets and papers instead of the checklist, the actual time, and how the slip was signed.
      await queryInterface.addColumn('handovers', 'occurred_at', { type: Sequelize.DATE }, { transaction });
      await queryInterface.addColumn('handovers', 'helmets', { type: Sequelize.SMALLINT }, { transaction });
      await queryInterface.addColumn('handovers', 'papers', { type: Sequelize.ARRAY(Sequelize.STRING(10)), allowNull: false, defaultValue: Sequelize.literal("'{}'::varchar(10)[]") }, { transaction });
      await queryInterface.addColumn('handovers', 'papers_returned', { type: Sequelize.BOOLEAN }, { transaction });
      await queryInterface.addColumn('handovers', 'signed_method', { type: Sequelize.STRING(14) }, { transaction });
      await queryInterface.addColumn('handovers', 'signed_on', { type: Sequelize.STRING(14) }, { transaction });
      await queryInterface.addColumn('handovers', 'signed_phone', { type: Sequelize.STRING(16) }, { transaction });
      await queryInterface.addColumn('handovers', 'signed_ip', { type: Sequelize.INET }, { transaction });
      await queryInterface.addColumn('handovers', 'signed_user_agent', { type: Sequelize.STRING(300) }, { transaction });
      await q(`UPDATE handovers SET occurred_at = created_at,
        papers_returned = CASE WHEN type = 'RETURN' THEN (checklist->>'documentsReturned')::boolean END,
        signed_method = CASE WHEN signed_at IS NOT NULL THEN 'APP_DRAWN' END,
        signed_on = CASE WHEN signed_at IS NOT NULL THEN 'RIDER_DEVICE' END`);
      await q('ALTER TABLE handovers ALTER COLUMN occurred_at SET NOT NULL, ALTER COLUMN occurred_at SET DEFAULT now()');
      // Emergency contacts given at signing move to the rider's profile (check-in asks for them now).
      await q(`INSERT INTO rider_profiles (user_id, emergency_name, emergency_phone, emergency_relationship)
        SELECT DISTINCT ON (b.user_id) b.user_id, h.emergency_contact->>'name', h.emergency_contact->>'phone', h.emergency_contact->>'relationship'
        FROM handovers h JOIN bookings b ON b.id = h.booking_id WHERE h.emergency_contact IS NOT NULL
        ORDER BY b.user_id, h.created_at DESC ON CONFLICT (user_id) DO NOTHING`);
      await queryInterface.removeColumn('handovers', 'checklist', { transaction });
      await queryInterface.removeColumn('handovers', 'emergency_contact', { transaction });
      await queryInterface.renameColumn('handovers', 'agreement_file_key', 'slip_file_key', { transaction });

      // Full driving licence / passport number; Aadhaar stays masked (R4).
      await queryInterface.addColumn('customer_documents', 'number', { type: Sequelize.STRING(32) }, { transaction });
      await q("ALTER TABLE customer_documents ADD CONSTRAINT customer_documents_no_aadhaar_number CHECK (type <> 'AADHAAR' OR number IS NULL)");

      await queryInterface.addColumn('vehicles', 'colour', { type: Sequelize.STRING(30) }, { transaction });
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await queryInterface.removeColumn('vehicles', 'colour', { transaction });
      await q('ALTER TABLE customer_documents DROP CONSTRAINT customer_documents_no_aadhaar_number');
      await queryInterface.removeColumn('customer_documents', 'number', { transaction });

      await queryInterface.renameColumn('handovers', 'slip_file_key', 'agreement_file_key', { transaction });
      await queryInterface.addColumn('handovers', 'emergency_contact', { type: Sequelize.JSONB }, { transaction });
      await queryInterface.addColumn('handovers', 'checklist', { type: Sequelize.JSONB }, { transaction });
      await q(`UPDATE handovers SET checklist = jsonb_build_object('helmetsReturned', true, 'documentsReturned', COALESCE(papers_returned, true)) WHERE type = 'RETURN'`);
      for (const c of ['signed_user_agent', 'signed_ip', 'signed_phone', 'signed_on', 'signed_method', 'papers_returned', 'papers', 'helmets', 'occurred_at']) {
        await queryInterface.removeColumn('handovers', c, { transaction });
      }
      await queryInterface.dropTable('condition_videos', { transaction });
      await queryInterface.dropTable('booking_checkins', { transaction });
      await queryInterface.dropTable('rider_profiles', { transaction });
      await queryInterface.removeColumn('bookings', 'slip_no', { transaction });
      await q('DROP SEQUENCE bookings_slip_no_seq');
      await queryInterface.removeColumn('bookings', 'terms_accepted_at', { transaction });
      await queryInterface.removeColumn('bookings', 'terms_version', { transaction });
    });
  },
};
