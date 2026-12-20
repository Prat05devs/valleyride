'use strict';
/**
 * Condition videos can be uploaded on the website. The file is deleted 10 days after upload (file_key becomes null);
 * uploaded_at and the desk's confirmation stay. WAITING = uploaded, not checked yet.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await queryInterface.addColumn('condition_videos', 'file_key', { type: Sequelize.STRING(300) }, { transaction });
      await queryInterface.addColumn('condition_videos', 'file_size', { type: Sequelize.INTEGER }, { transaction });
      await queryInterface.addColumn('condition_videos', 'uploaded_at', { type: Sequelize.DATE }, { transaction });
      await q(`ALTER TABLE condition_videos DROP CONSTRAINT condition_videos_status,
        ADD CONSTRAINT condition_videos_status CHECK (status IN ('WAITING','RESEND','CONFIRMED')),
        ADD CONSTRAINT condition_videos_file CHECK (file_key IS NULL OR (uploaded_at IS NOT NULL AND file_size IS NOT NULL))`);
      // The hourly clean-up looks for files past their 10 days.
      await q('CREATE INDEX condition_videos_expiry ON condition_videos (uploaded_at) WHERE file_key IS NOT NULL');
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const q = (sql) => queryInterface.sequelize.query(sql, { transaction });
      await q("DELETE FROM condition_videos WHERE status = 'WAITING'");
      await q(`ALTER TABLE condition_videos DROP CONSTRAINT condition_videos_file, DROP CONSTRAINT condition_videos_status,
        ADD CONSTRAINT condition_videos_status CHECK (status IN ('RESEND','CONFIRMED'))`);
      for (const c of ['uploaded_at', 'file_size', 'file_key']) await queryInterface.removeColumn('condition_videos', c, { transaction });
    });
  },
};
