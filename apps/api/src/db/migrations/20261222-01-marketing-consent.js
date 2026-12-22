'use strict';
/**
 * Email for marketing (owner, 22 December 2026): riders give an email before paying, and may agree to Valley Ride
 * news and offers by email. marketing_ok_at is when they agreed; null means no (the box is never pre-ticked).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('users', 'marketing_ok_at', { type: Sequelize.DATE });
  },
  async down(queryInterface) {
    await queryInterface.removeColumn('users', 'marketing_ok_at');
  },
};
