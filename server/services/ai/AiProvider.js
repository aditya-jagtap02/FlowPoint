export class AiProvider {
  constructor(providerName) {
    this.providerName = providerName;
  }

  async generateRecommendations(_params) {
    throw new Error(`${this.providerName}: generateRecommendations() is not implemented`);
  }
}
