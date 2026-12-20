import { DataTypes, Model, Sequelize, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import type { EmergencyContact, StayType } from '@valleyride/shared';

/** The slip's customer section for one booking, kept as given so a signed slip never changes with the profile. */
export class BookingCheckin extends Model<InferAttributes<BookingCheckin>, InferCreationAttributes<BookingCheckin>> {
  declare bookingId: string;
  declare fullName: string;
  declare fatherName: string | null;
  declare whatsappPhone: string;
  declare permanentAddress: string;
  declare arrivingFrom: string;
  declare stayType: StayType;
  declare dormRoomNo: string | null;
  declare stayName: string | null;
  declare destination: string;
  declare emergencyContact: EmergencyContact;
  declare completedVia: 'RIDER' | 'STAFF';
  declare completedBy: string;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    BookingCheckin.init({
      bookingId:        { type: DataTypes.UUID, primaryKey: true },
      fullName:         { type: DataTypes.STRING(120), allowNull: false },
      fatherName:       { type: DataTypes.STRING(120) },
      whatsappPhone:    { type: DataTypes.STRING(16), allowNull: false },
      permanentAddress: { type: DataTypes.TEXT, allowNull: false },
      arrivingFrom:     { type: DataTypes.STRING(120), allowNull: false },
      stayType:         { type: DataTypes.STRING(10), allowNull: false },
      dormRoomNo:       { type: DataTypes.STRING(20) },
      stayName:         { type: DataTypes.STRING(160) },
      destination:      { type: DataTypes.STRING(200), allowNull: false },
      emergencyContact: { type: DataTypes.JSONB, allowNull: false },
      completedVia:     { type: DataTypes.STRING(8), allowNull: false },
      completedBy:      { type: DataTypes.UUID, allowNull: false },
      updatedAt:        DataTypes.DATE,
    }, { sequelize, tableName: 'booking_checkins', underscored: true });
  }

  static associate(models: any) {
    BookingCheckin.belongsTo(models.Booking, { foreignKey: 'bookingId', as: 'booking' });
  }
}
