'use strict';
/**
 * Reviews as testimonials (owner, 21 December 2026). public_ok: the rider agreed that their first name, stars and
 * note may be shown on the website. featured_at: staff picked it for the website; only possible with consent.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn('reviews', 'public_ok', { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false }, { transaction });
      await queryInterface.addColumn('reviews', 'featured_at', { type: Sequelize.DATE }, { transaction });
      await queryInterface.sequelize.query(`ALTER TABLE reviews ADD CONSTRAINT reviews_featured_needs_consent CHECK (featured_at IS NULL OR public_ok);
        CREATE INDEX reviews_featured ON reviews (featured_at DESC) WHERE featured_at IS NOT NULL;
        CREATE INDEX reviews_created ON reviews (created_at DESC);`, { transaction });
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(`DROP INDEX IF EXISTS reviews_created; DROP INDEX IF EXISTS reviews_featured;
        ALTER TABLE reviews DROP CONSTRAINT reviews_featured_needs_consent;`, { transaction });
      await queryInterface.removeColumn('reviews', 'featured_at', { transaction });
      await queryInterface.removeColumn('reviews', 'public_ok', { transaction });
    });
  },
};
