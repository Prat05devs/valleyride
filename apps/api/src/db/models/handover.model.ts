import { DataTypes, Model, Sequelize, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import type { HandoverType, ReturnCharges, SignedOn, SignMethod, VehiclePaper } from '@valleyride/shared';

/** One row at pickup and one at return. The pickup row also records how the rider signed the rental slip. */
export class Handover extends Model<InferAttributes<Handover>, InferCreationAttributes<Handover>> {
  declare id: CreationOptional<string>;
  declare bookingId: string;
  declare type: HandoverType;
  declare occurredAt: CreationOptional<Date>;
  declare odometerKm: number;
  declare fuelLevel: number | null;
  /** Issued at pickup, returned at return. */
  declare helmets: number | null;
  /** Papers handed over with the bike (pickup). */
  declare papers: CreationOptional<VehiclePaper[]>;
  declare papersReturned: CreationOptional<boolean | null>;
  declare photos: CreationOptional<{ key: string; label: string }[]>;
  declare damageNotes: string | null;
  /** Frozen copy of the slip at the moment it was signed (pickup) or the return was recorded. */
  declare slipFileKey: CreationOptional<string | null>;
  declare staffId: string;
  declare signedAt: CreationOptional<Date | null>;
  declare signedMethod: CreationOptional<SignMethod | null>;
  declare signedOn: CreationOptional<SignedOn | null>;
  declare signedPhone: CreationOptional<string | null>;
  declare signedIp: CreationOptional<string | null>;
  declare signedUserAgent: CreationOptional<string | null>;
  declare charges: CreationOptional<ReturnCharges | null>;
  declare createdAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    Handover.init({
      id:              { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      bookingId:       { type: DataTypes.UUID, allowNull: false },
      type:            { type: DataTypes.STRING, allowNull: false },
      occurredAt:      { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
      odometerKm:      { type: DataTypes.INTEGER, allowNull: false },
      fuelLevel:       { type: DataTypes.SMALLINT },
      helmets:         { type: DataTypes.SMALLINT },
      papers:          { type: DataTypes.ARRAY(DataTypes.STRING(10)), allowNull: false, defaultValue: [] },
      papersReturned:  { type: DataTypes.BOOLEAN },
      photos:          { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
      damageNotes:     { type: DataTypes.TEXT },
      slipFileKey:     { type: DataTypes.TEXT },
      staffId:         { type: DataTypes.UUID, allowNull: false },
      signedAt:        { type: DataTypes.DATE },
      signedMethod:    { type: DataTypes.STRING(14) },
      signedOn:        { type: DataTypes.STRING(14) },
      signedPhone:     { type: DataTypes.STRING(16) },
      signedIp:        { type: DataTypes.INET },
      signedUserAgent: { type: DataTypes.STRING(300) },
      charges:         { type: DataTypes.JSONB },
      createdAt:       DataTypes.DATE,
    }, { sequelize, tableName: 'handovers', underscored: true });
  }

  static associate(models: any) {
    Handover.belongsTo(models.Booking, { foreignKey: 'bookingId', as: 'booking' });
    Handover.belongsTo(models.User, { foreignKey: 'staffId', as: 'staff' });
  }
}
