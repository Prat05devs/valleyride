import { DataTypes, Model, Sequelize, InferAttributes, InferCreationAttributes } from 'sequelize';

/** Facts about the rider that are reused on the next rental (prefill for check-in). */
export class RiderProfile extends Model<InferAttributes<RiderProfile>, InferCreationAttributes<RiderProfile>> {
  declare userId: string;
  declare fatherName: string | null;
  declare whatsappPhone: string | null;
  declare permanentAddress: string | null;
  declare emergencyName: string | null;
  declare emergencyPhone: string | null;
  declare emergencyRelationship: string | null;

  static initModel(sequelize: Sequelize) {
    RiderProfile.init({
      userId:                { type: DataTypes.UUID, primaryKey: true },
      fatherName:            { type: DataTypes.STRING(120) },
      whatsappPhone:         { type: DataTypes.STRING(16) },
      permanentAddress:      { type: DataTypes.TEXT },
      emergencyName:         { type: DataTypes.STRING(80) },
      emergencyPhone:        { type: DataTypes.STRING(16) },
      emergencyRelationship: { type: DataTypes.STRING(20) },
    }, { sequelize, tableName: 'rider_profiles', underscored: true });
  }

  static associate(models: any) {
    RiderProfile.belongsTo(models.User, { foreignKey: 'userId', as: 'user' });
  }
}
